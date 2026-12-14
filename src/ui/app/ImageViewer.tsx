// The image viewer: a click on an image in a text shows it large, over the window. See docs/SPEC.md section 7.5.
// - Zoom: the mouse wheel, a pinch on the trackpad, the + and − buttons or keys. There is no practical upper limit.
// - Move: drag the image. Double-click: fit to the window, or zoom in at that point.
// - Close: Esc, the close button, or a click outside the image.
// Panzoom (MIT) does the pan and the pinch on touch screens; the wheel and the WebKit trackpad pinch are handled here.

import Panzoom, { type PanzoomObject } from "@panzoom/panzoom";
import { Maximize, Minus, Plus, Scan, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/i18n";
import "./imageViewer.css";

/** An image to show: its URL (an object URL of a vault image) and its alt text. */
export type ViewedImage = { src: string; alt: string };

const VIEW_EVENT = "inspoboard-view-image";

/** Shows an image in the viewer. */
export function viewImage(image: ViewedImage): void {
  window.dispatchEvent(new CustomEvent<ViewedImage>(VIEW_EVENT, { detail: image }));
}

/** One image pixel can become this many screen points: in practice, no limit. */
export const MAX_SCALE = 256;
/** A zoom step of the buttons and keys. */
const STEP = 1.5;

/** The scale that shows all of an image of this size in a stage of that size, with a margin; never above 1 (actual size). */
export function fitScale(image: { w: number; h: number }, stage: { w: number; h: number }): number {
  if (image.w <= 0 || image.h <= 0) return 1;
  return Math.min(1, (stage.w - 48) / image.w, (stage.h - 128) / image.h);
}

/**
 * The pan that puts the middle of the image in the middle of the stage. The image lies at the top left of the stage;
 * Panzoom scales it around its middle and multiplies the pan by the scale.
 */
export function centerPan(image: { w: number; h: number }, stage: { w: number; h: number }, scale: number): { x: number; y: number } {
  return { x: (stage.w - image.w) / 2 / scale, y: (stage.h - image.h) / 2 / scale };
}

/** The next scale for a wheel movement (pixels, or lines for a mouse with steps). */
export function wheelScale(scale: number, deltaY: number, deltaMode: number, limits: { min: number; max: number }): number {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.min(limits.max, Math.max(limits.min, scale * Math.exp(-pixels * 0.0025)));
}

export function ImageViewer() {
  const [image, setImage] = useState<ViewedImage | null>(null);
  useEffect(() => {
    const show = (event: Event) => setImage((event as CustomEvent<ViewedImage>).detail);
    window.addEventListener(VIEW_EVENT, show);
    return () => window.removeEventListener(VIEW_EVENT, show);
  }, []);
  if (image === null) return null;
  return createPortal(<ImageStage key={image.src} image={image} onClose={() => setImage(null)} />, document.body);
}

function ImageStage({ image, onClose }: { image: ViewedImage; onClose(): void }) {
  const backdrop = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const zoom = useRef<PanzoomObject | null>(null);
  const fit = useRef(1);
  const press = useRef<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [scale, setScale] = useState(1);
  const [failed, setFailed] = useState(false);

  // The focus comes back to the text after the viewer closes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backdrop.current?.focus();
    return () => before?.focus({ preventScroll: true });
  }, []);

  // Panzoom on the image at its actual size; the start scale fits it into the window.
  useEffect(() => {
    const element = picture.current;
    const box = stage.current;
    if (size === null || element === null || box === null) return;
    fit.current = fitScale(size, { w: box.clientWidth, h: box.clientHeight });
    const start = centerPan(size, { w: box.clientWidth, h: box.clientHeight }, fit.current);
    const panzoom = Panzoom(element, {
      startScale: fit.current,
      startX: start.x,
      startY: start.y,
      minScale: fit.current / 4,
      maxScale: MAX_SCALE,
      step: 0.5,
      canvas: true,
      cursor: "grab",
      animate: false,
    });
    zoom.current = panzoom;
    setScale(fit.current);
    const changed = (event: Event) => setScale((event as CustomEvent<{ scale: number }>).detail.scale);
    element.addEventListener("panzoomchange", changed);
    // The wheel zooms at the pointer. A trackpad pinch in Chromium comes as a wheel event with the Control key.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const next = wheelScale(panzoom.getScale(), event.deltaY, event.deltaMode, { min: fit.current / 4, max: MAX_SCALE });
      panzoom.zoomToPoint(next, { clientX: event.clientX, clientY: event.clientY });
    };
    // A trackpad pinch in WebKit (the app window on macOS) comes as gesture events.
    let gestureStart = 1;
    const gestureBegin = (event: Event) => {
      event.preventDefault();
      gestureStart = panzoom.getScale();
    };
    const gesture = (event: Event) => {
      event.preventDefault();
      const pinch = event as Event & { scale: number; clientX: number; clientY: number };
      panzoom.zoomToPoint(Math.min(MAX_SCALE, Math.max(fit.current / 4, gestureStart * pinch.scale)), { clientX: pinch.clientX, clientY: pinch.clientY });
    };
    box.addEventListener("wheel", wheel, { passive: false });
    box.addEventListener("gesturestart", gestureBegin);
    box.addEventListener("gesturechange", gesture);
    return () => {
      box.removeEventListener("wheel", wheel);
      box.removeEventListener("gesturestart", gestureBegin);
      box.removeEventListener("gesturechange", gesture);
      element.removeEventListener("panzoomchange", changed);
      panzoom.destroy();
      zoom.current = null;
    };
  }, [size]);

  const zoomBy = useCallback((factor: number) => {
    const panzoom = zoom.current;
    const box = stage.current?.getBoundingClientRect();
    if (panzoom === null || box === undefined) return;
    const next = Math.min(MAX_SCALE, Math.max(fit.current / 4, panzoom.getScale() * factor));
    panzoom.zoomToPoint(next, { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 });
  }, []);
  const showAll = useCallback(() => {
    const panzoom = zoom.current;
    const box = stage.current;
    if (panzoom === null || box === null || size === null) return;
    const middle = centerPan(size, { w: box.clientWidth, h: box.clientHeight }, fit.current);
    panzoom.zoom(fit.current, { force: true });
    panzoom.pan(middle.x, middle.y, { force: true });
  }, [size]);
  const actualSize = useCallback(() => zoomBy(1 / (zoom.current?.getScale() ?? 1)), [zoomBy]);

  const keys = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") onClose();
    else if (event.key === "+" || event.key === "=") zoomBy(STEP);
    else if (event.key === "-" || event.key === "_") zoomBy(1 / STEP);
    else if (event.key === "0") showAll();
    else if (event.key === "1") actualSize();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  // A double-click: zoom in at that point (three steps), or back to the whole image.
  const doubleClick = (event: React.MouseEvent) => {
    const panzoom = zoom.current;
    if (panzoom === null) return;
    if (panzoom.getScale() > fit.current * 1.05) showAll();
    else panzoom.zoomToPoint(Math.min(MAX_SCALE, fit.current * STEP ** 3), { clientX: event.clientX, clientY: event.clientY });
  };

  // A click outside the image (not a drag) closes the viewer.
  const pointerDown = (event: React.PointerEvent) => {
    press.current = { x: event.clientX, y: event.clientY };
  };
  const click = (event: React.MouseEvent) => {
    const start = press.current;
    press.current = null;
    // Panzoom captures the pointer on the stage, so the click target is not the image: test the place of the click.
    const box = size !== null ? picture.current?.getBoundingClientRect() : undefined;
    const onImage = box !== undefined && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (onImage || start === null || event.detail > 1) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) onClose();
  };

  const percent = `${scale >= 10 ? Math.round(scale * 100).toLocaleString() : Math.round(scale * 100)}%`;
  return (
    <div ref={backdrop} className="image-viewer" role="dialog" aria-modal="true" aria-label={image.alt || t("Image")} tabIndex={-1} onKeyDown={keys}>
      <div className="image-viewer-bar" onPointerDown={(event) => event.stopPropagation()}>
        {image.alt !== "" && <span className="image-viewer-title" title={image.alt}>{image.alt}</span>}
        <button type="button" className="icon-button" title={t("Zoom out (−)")} aria-label={t("Zoom out (−)")} onClick={() => zoomBy(1 / STEP)}>
          <Minus size={15} />
        </button>
        <span className="image-viewer-scale" title={t("Size: 100% is one image pixel for one screen point")}>{percent}</span>
        <button type="button" className="icon-button" title={t("Zoom in (+)")} aria-label={t("Zoom in (+)")} onClick={() => zoomBy(STEP)}>
          <Plus size={15} />
        </button>
        <button type="button" className="icon-button" title={t("Show all of the image (0)")} aria-label={t("Show all of the image (0)")} onClick={showAll}>
          <Maximize size={15} />
        </button>
        <button type="button" className="icon-button" title={t("Actual size (1)")} aria-label={t("Actual size (1)")} onClick={actualSize}>
          <Scan size={15} />
        </button>
        <button type="button" className="icon-button" title={t("Close (Esc)")} aria-label={t("Close (Esc)")} onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div ref={stage} className="image-viewer-stage" onPointerDownCapture={pointerDown} onClick={click} onDoubleClick={doubleClick}>
        {failed ? (
          <p className="image-viewer-problem">{t("The image cannot be shown.")}</p>
        ) : (
          <img
            ref={picture}
            src={image.src}
            alt={image.alt}
            draggable={false}
            style={size === null ? { visibility: "hidden" } : { width: size.w, height: size.h }}
            onLoad={(event) => setSize({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
            onError={() => setFailed(true)}
          />
        )}
      </div>
      <p className="image-viewer-hint">{t("Scroll or pinch to zoom. Drag to move. Double-click: zoom in or show all. Esc closes.")}</p>
    </div>
  );
}
