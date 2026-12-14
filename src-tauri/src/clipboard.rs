//! Images on the system clipboard. The WebView does not always give a pasted image to the page (WebKit hides some
//! clipboard types, and a file copied in Finder comes only as its name), so the backend reads the clipboard itself.

use std::path::PathBuf;

/// An image on the clipboard.
pub enum ClipImage {
    /// An image file (copied in Finder).
    File(PathBuf),
    /// Image bytes (a screenshot, an image copied from an app or a web page), with their file extension.
    Bytes(Vec<u8>, &'static str),
}

/// The images on the clipboard, in order. Empty if there are none (or on systems other than macOS, for now).
#[cfg(target_os = "macos")]
pub fn images() -> Vec<ClipImage> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL, NSPasteboardTypePNG, NSPasteboardTypeTIFF};
    use objc2_foundation::{NSString, NSURL};

    let jpeg = NSString::from_str("public.jpeg");
    let mut found = Vec::new();
    let Some(items) = NSPasteboard::generalPasteboard().pasteboardItems() else { return found };
    for item in items.iter() {
        // A copied file: its path (Finder gives a file reference URL; `filePathURL` makes it a normal path).
        if let Some(text) = item.stringForType(unsafe { NSPasteboardTypeFileURL }) {
            let path = NSURL::URLWithString(&text).and_then(|url| url.filePathURL()).and_then(|url| url.path());
            if let Some(path) = path {
                found.push(ClipImage::File(PathBuf::from(path.to_string())));
            }
            continue;
        }
        let kinds: [(&NSString, &'static str); 3] = [(unsafe { NSPasteboardTypePNG }, "png"), (&jpeg, "jpg"), (unsafe { NSPasteboardTypeTIFF }, "tiff")];
        if let Some((data, extension)) = kinds.iter().find_map(|(kind, extension)| item.dataForType(kind).map(|data| (data, *extension))) {
            found.push(ClipImage::Bytes(data.to_vec(), extension));
        }
    }
    found
}

#[cfg(not(target_os = "macos"))]
pub fn images() -> Vec<ClipImage> {
    Vec::new()
}

/// The clipboard type of Apple Notes text: a keyed archive (`ICNotePasteboardData`) that holds the note document (a
/// protocol buffer with the text and its styles). The WebView does not give this type to the page.
const NOTES_TYPE: &str = "com.apple.notes.richtext";
/// The clipboard type that marks a copy from Inspoboard: its plain text is the Markdown, so a paste uses that text.
const OWN_TYPE: &str = "app.inspoboard.markdown";

/// The note document of Apple Notes text on the clipboard (src/ui/editor/notesText.ts reads it). None if there is
/// none, or if the copy is from Inspoboard (then the plain text is the Markdown).
#[cfg(target_os = "macos")]
pub fn notes_text() -> Option<Vec<u8>> {
    use objc2_app_kit::NSPasteboard;
    use objc2_foundation::NSString;

    let board = NSPasteboard::generalPasteboard();
    let item = board.pasteboardItems()?.firstObject()?;
    if item.dataForType(&NSString::from_str(OWN_TYPE)).is_some() {
        return None;
    }
    let data = item.dataForType(&NSString::from_str(NOTES_TYPE))?;
    notes_document(&data.to_vec())
}

#[cfg(not(target_os = "macos"))]
pub fn notes_text() -> Option<Vec<u8>> {
    None
}

/// Puts text on the clipboard: the Markdown as plain text, HTML for other apps, and (if given) a note document for
/// Apple Notes, which keeps its styles (title, headings, check lists, colors). Returns false on other systems.
#[cfg(target_os = "macos")]
pub fn write_text(plain: &str, html: &str, notes: Option<&[u8]>) -> Result<bool, String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeHTML, NSPasteboardTypeString};
    use objc2_foundation::{NSData, NSString};

    let board = NSPasteboard::generalPasteboard();
    board.clearContents();
    let ok = |done: bool| if done { Ok(()) } else { Err("The text could not be put on the clipboard.".to_string()) };
    ok(board.setString_forType(&NSString::from_str(plain), unsafe { NSPasteboardTypeString }))?;
    ok(board.setString_forType(&NSString::from_str(html), unsafe { NSPasteboardTypeHTML }))?;
    ok(board.setString_forType(&NSString::from_str(plain), &NSString::from_str(OWN_TYPE)))?;
    if let Some(document) = notes {
        let archive = notes_archive(document)?;
        ok(board.setData_forType(Some(&NSData::with_bytes(&archive)), &NSString::from_str(NOTES_TYPE)))?;
    }
    Ok(true)
}

#[cfg(not(target_os = "macos"))]
pub fn write_text(_plain: &str, _html: &str, _notes: Option<&[u8]>) -> Result<bool, String> {
    Ok(false)
}

/// The note document in a Notes clipboard archive: the root object's `attributedStringData`.
pub fn notes_document(archive: &[u8]) -> Option<Vec<u8>> {
    use plist::Value;
    let top = Value::from_reader(std::io::Cursor::new(archive)).ok()?;
    let top = top.as_dictionary()?;
    let objects = top.get("$objects")?.as_array()?;
    let object = |value: &Value| value.as_uid().and_then(|uid| objects.get(uid.get() as usize));
    let root = object(top.get("$top")?.as_dictionary()?.get("root")?)?.as_dictionary()?;
    match object(root.get("attributedStringData")?)? {
        Value::Data(bytes) => Some(bytes.clone()),
        Value::Dictionary(data) => data.get("NS.data")?.as_data().map(<[u8]>::to_vec),
        _ => None,
    }
}

/// A Notes clipboard archive that holds a note document. The same objects as a copy in Notes: the document, and an
/// empty data store (a note without attachments).
pub fn notes_archive(document: &[u8]) -> Result<Vec<u8>, String> {
    use plist::{Dictionary, Uid, Value};
    let class = |name: &str, classes: &[&str]| {
        let mut entry = Dictionary::new();
        entry.insert("$classname".into(), Value::String(name.into()));
        entry.insert("$classes".into(), Value::Array(classes.iter().map(|name| Value::String((*name).into())).collect()));
        Value::Dictionary(entry)
    };
    let uid = |index: u64| Value::Uid(Uid::new(index));
    let dict = |entries: Vec<(&str, Value)>| Value::Dictionary(entries.into_iter().map(|(key, value)| (key.to_string(), value)).collect());
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
    let id = format!("{:08X}-0000-4000-8000-{:012X}", std::process::id(), nanos & 0xFFFF_FFFF_FFFF);
    let objects = vec![
        Value::String("$null".into()),
        dict(vec![("attributedStringData", uid(2)), ("dataPersister", uid(4)), ("$class", uid(14))]),
        dict(vec![("NS.data", Value::Data(document.to_vec())), ("$class", uid(3))]),
        class("NSMutableData", &["NSMutableData", "NSData", "NSObject"]),
        dict(vec![
            ("accumulatedDataSize", Value::Integer(0.into())),
            ("objectIdentifier", uid(10)),
            ("allURLs", uid(8)),
            ("identifierToDataDictionary", uid(11)),
            ("cacheDirectoryURL", uid(5)),
            ("$class", uid(13)),
        ]),
        dict(vec![("NS.base", uid(0)), ("NS.relative", uid(6)), ("$class", uid(7))]),
        Value::String(format!("file:///tmp/inspoboard-notes-{id}/")),
        class("NSURL", &["NSURL", "NSObject"]),
        dict(vec![("NS.objects", Value::Array(Vec::new())), ("$class", uid(9))]),
        class("NSMutableArray", &["NSMutableArray", "NSArray", "NSObject"]),
        Value::String(id),
        dict(vec![("NS.keys", Value::Array(Vec::new())), ("NS.objects", Value::Array(Vec::new())), ("$class", uid(12))]),
        class("NSMutableDictionary", &["NSMutableDictionary", "NSDictionary", "NSObject"]),
        class("ICDataPersister", &["ICDataPersister", "NSObject"]),
        class("ICNotePasteboardData", &["ICNotePasteboardData", "NSObject"]),
    ];
    let archive = dict(vec![
        ("$version", Value::Integer(100000.into())),
        ("$archiver", Value::String("NSKeyedArchiver".into())),
        ("$top", dict(vec![("root", uid(1))])),
        ("$objects", Value::Array(objects)),
    ]);
    let mut out = Vec::new();
    archive.to_writer_binary(&mut out).map_err(|error| format!("The Notes text could not be made: {error}"))?;
    Ok(out)
}

/// TIFF bytes (the macOS clipboard type of many images) as PNG bytes. A text holds only PNG, JPEG, GIF, or WebP.
pub fn tiff_to_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let image = image::load_from_memory_with_format(bytes, image::ImageFormat::Tiff).map_err(|error| format!("The image could not be read: {error}"))?;
    let mut out = std::io::Cursor::new(Vec::new());
    image.write_to(&mut out, image::ImageFormat::Png).map_err(|error| format!("The image could not be converted: {error}"))?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiff_becomes_png() {
        let mut tiff = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(3, 2, image::Rgba([10, 20, 30, 255])).write_to(&mut tiff, image::ImageFormat::Tiff).unwrap();
        let png = tiff_to_png(tiff.get_ref()).unwrap();
        let back = image::load_from_memory_with_format(&png, image::ImageFormat::Png).unwrap();
        assert_eq!((back.width(), back.height()), (3, 2));
        assert!(tiff_to_png(b"not an image").is_err());
    }

    #[test]
    fn notes_archive_holds_its_document() {
        let document = b"\x12\x05Title\x2a\x06\x08\x05\x12\x02\x08\x00".to_vec();
        let archive = notes_archive(&document).unwrap();
        assert_eq!(notes_document(&archive), Some(document));
        assert_eq!(notes_document(b"not a plist"), None);
    }
}
