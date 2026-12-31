import { describe, expect, it } from "vitest";

import { lostOnSave } from "./product-description-losses";

const HOSTS = ["static.acropora.hu"];

/*
  Each line is a shape from the live long texts (2026-12-26). What turns this
  red: a loss the customer sees kept quiet, or a warning about markup that
  never showed (most texts carry some, and a warning on all of them is not read).
*/
describe("lostOnSave", () => {
  it.each([
    [
      "a picture from another host, not the own one",
      '<p><img src="https://static.acropora.hu/a.webp"><img src="https://shop.unas.hu/b.png"></p>',
      ["1 kép (kép csak a saját képtárhelyünkről maradhat meg)"],
    ],
    [
      "an embedded video",
      '<iframe src="https://www.youtube.com/embed/abc"></iframe>',
      ["1 beágyazott videó"],
    ],
    [
      "a link with a broken address",
      '<p><a href="FLIPPER">x</a> <a href="https://acropora.hu">y</a></p>',
      ["1 hivatkozás (a szövege megmarad)"],
    ],
    ["heading levels", "<h4>Használat</h4><h2>Cím</h2>", ["alcímek kiemelése"]],
    [
      "a red warning",
      '<p><span style="font-weight: bold; color: #ff0000;">Figyelem</span></p>',
      ["betűszín vagy betűméret"],
    ],
    [
      "text size",
      '<p style="font-size: 14px;">x</p>',
      ["betűszín vagy betűméret"],
    ],
    ["alignment", '<p style="text-align: center;">x</p>', ["igazítás"]],
    ["an index", "<p>CO<sub>2</sub></p>", ["alsó és felső index"]],
  ])("names %s", (_name, html, lost) => {
    expect(lostOnSave(html, HOSTS)).toEqual(lost);
  });

  it.each([
    [
      "a table with borders and widths",
      '<table border="1" style="border-collapse: collapse; width: 100%;"><tbody><tr class="r"><td style="width: 50%;"><strong>PAR</strong></td></tr></tbody></table>',
    ],
    [
      "leftover markup",
      '<meta charset="utf-8"><div class="x"><span class="y">a <b>b</b></span></div>',
    ],
    [
      "black text and a grey band, which the shop drops too",
      '<p style="color: #000000; background-color: #d9d9d9;">x</p>',
    ],
    [
      "an own picture and a good link",
      '<p><img src="https://static.acropora.hu/a.webp"><a href="https://acropora.hu">y</a></p>',
    ],
    ["no text", ""],
  ])("is silent about %s", (_name, html) => {
    expect(lostOnSave(html, HOSTS)).toEqual([]);
  });
});
