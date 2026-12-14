import { describe, expect, it } from "vitest";
import { imageAlt, imageMarkdown, pastedImageName, vaultImagePath } from "../src/ui/editor/images";
import { previewOf } from "../src/ui/board/boardModel";
import { centerPan, fitScale, MAX_SCALE, wheelScale } from "../src/ui/app/ImageViewer";

describe("images in a text", () => {
  it("accepts only vault images; a web image is not loaded", () => {
    expect(vaultImagePath("images/pasted-0123abcd.png")).toBe("images/pasted-0123abcd.png");
    expect(vaultImagePath(" <images/a.JPG> ")).toBe("images/a.JPG");
    expect(vaultImagePath("https://a.example/a.png")).toBeNull();
    expect(vaultImagePath("images/../vault.json")).toBeNull();
    expect(vaultImagePath("images/.hidden.png")).toBeNull();
    expect(vaultImagePath("images/a/b.png")).toBeNull();
  });

  it("names pasted images by type and writes plain Markdown", () => {
    expect(pastedImageName({ name: "image.png", type: "image/png" })).toBe("pasted.png");
    expect(pastedImageName({ name: "My photo!.jpeg", type: "image/jpeg" })).toBe("My-photo.jpg");
    expect(pastedImageName({ name: "", type: "image/webp" })).toBe("pasted.webp");
    expect(pastedImageName({ name: "a.svg", type: "image/svg+xml" })).toBeNull();
    expect(imageMarkdown("images/a.png", "a [b]\nc")).toBe("![a  b  c](images/a.png)");
    expect(previewOf("Look:\n![sky](images/sky.png)")).toBe("Look:\n[sky]");
  });

  it("keeps the width of an image in its alt text, as in Obsidian", () => {
    expect(imageAlt("sky|320")).toEqual({ alt: "sky", width: 320, place: null });
    expect(imageAlt("|320x200")).toEqual({ alt: "", width: 320, place: null });
    expect(imageAlt("a | b")).toEqual({ alt: "a | b", width: null, place: null });
    expect(imageAlt("sky")).toEqual({ alt: "sky", width: null, place: null });
    // Place at a side (after the width).
    expect(imageAlt("sky|320|right")).toEqual({ alt: "sky", width: 320, place: "right" });
    expect(imageAlt("sky|Left")).toEqual({ alt: "sky", width: null, place: "left" });
    expect(imageAlt("|left")).toEqual({ alt: "", width: null, place: "left" });
    expect(imageMarkdown("images/sky.png", "sky", 320, "right")).toBe("![sky|320|right](images/sky.png)");
    expect(imageMarkdown("images/sky.png", "", null, "left")).toBe("![|left](images/sky.png)");
    expect(imageMarkdown("images/sky.png", "sky", 319.6)).toBe("![sky|320](images/sky.png)");
    expect(imageMarkdown("images/sky.png", "a|b")).toBe("![a b](images/sky.png)");
    expect(previewOf("![sky|320](images/sky.png)")).toBe("[sky]");
  });

  it("the viewer fits a large photo into the window and zooms with the wheel without a practical limit", () => {
    // A 4032 x 3024 phone photo in a 1200 x 800 window: all of it shows (margins for the bar).
    const fit = fitScale({ w: 4032, h: 3024 }, { w: 1200, h: 800 });
    expect(fit).toBeCloseTo((800 - 128) / 3024, 5);
    // Centered: the middle of the scaled image is the middle of the stage.
    const pan = centerPan({ w: 4032, h: 3024 }, { w: 1200, h: 800 }, fit);
    // (Panzoom: scale around the middle of the image, then the pan times the scale.)
    expect(2016 + fit * pan.x).toBeCloseTo(600, 6);
    expect(1512 + fit * pan.y).toBeCloseTo(400, 6);
    // A small image is not made larger than its actual size.
    expect(fitScale({ w: 200, h: 100 }, { w: 1200, h: 800 })).toBe(1);
    expect(fitScale({ w: 0, h: 0 }, { w: 1200, h: 800 })).toBe(1);
    const limits = { min: fit / 4, max: MAX_SCALE };
    // Up (negative delta) zooms in, down zooms out; a mouse with steps (lines) moves more per event.
    expect(wheelScale(1, -100, 0, limits)).toBeGreaterThan(1);
    expect(wheelScale(1, 100, 0, limits)).toBeLessThan(1);
    expect(wheelScale(1, -3, 1, limits)).toBeCloseTo(wheelScale(1, -48, 0, limits), 5);
    // Many wheel steps: the scale goes far beyond the actual size, up to the limit, and down to a quarter of the fit.
    let scale = fit;
    for (let step = 0; step < 400; step += 1) scale = wheelScale(scale, -100, 0, limits);
    expect(scale).toBe(MAX_SCALE);
    expect(MAX_SCALE).toBeGreaterThanOrEqual(100);
    for (let step = 0; step < 800; step += 1) scale = wheelScale(scale, 100, 0, limits);
    expect(scale).toBeCloseTo(fit / 4, 8);
  });
});
