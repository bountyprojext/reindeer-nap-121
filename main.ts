// Santa's reindeer, caught napping on the job — a wordless picture.
// Pure Node, no dependencies, no network. Draws the whole scene with a
// tiny supersampling rasterizer and writes one PNG to /output/entry.png
// (or $ENTRY_PATH for local previews).

import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const W = 1024;
const H = 1024;
const SS = 2; // supersample factor; box-downsampled at the end
const IW = W * SS;
const IH = H * SS;
const px = new Uint8ClampedArray(IW * IH * 4);

// ---------- palette ----------
const C = {
  skyTop: [18, 32, 72], skyMid: [34, 58, 110], skyLow: [74, 104, 158],
  moon: [246, 238, 205], moonShade: [226, 214, 176],
  hillFar: [120, 152, 205], hillNear: [168, 196, 232],
  snow: [238, 246, 255], snowShade: [188, 212, 242], shadow: [96, 132, 196, 0.35],
  pine: [26, 82, 62], pineDark: [18, 62, 48], trunk: [92, 58, 36],
  coat: [154, 90, 51], coatDark: [122, 66, 38], coatFar: [108, 58, 34],
  cream: [243, 221, 186], muzzle: [232, 199, 158], antler: [110, 69, 37],
  hoof: [62, 42, 34], noseRed: [214, 40, 48], pink: [244, 150, 150],
  harness: [176, 32, 42], harnessDark: [138, 24, 34], gold: [242, 178, 52],
  goldDark: [198, 138, 30], sleigh: [186, 36, 44], sleighDark: [146, 26, 36],
  sack: [38, 110, 72], sackDark: [28, 88, 56],
  santaRed: [196, 38, 44], santaDark: [158, 28, 36], fur: [250, 248, 244],
  skin: [246, 196, 160], boot: [44, 36, 38], ink: [46, 30, 26],
  outline: [52, 34, 30], zzz: [206, 228, 255],
  teal: [44, 150, 158], purple: [128, 84, 176], warm: [255, 206, 92],
};

function blend(i, col) {
  const a = col.length > 3 ? col[3] : 1;
  if (a >= 1) { px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; px[i + 3] = 255; }
  else {
    px[i] += (col[0] - px[i]) * a;
    px[i + 1] += (col[1] - px[i + 1]) * a;
    px[i + 2] += (col[2] - px[i + 2]) * a;
    px[i + 3] = 255;
  }
}

// Scan the bounding box of a shape; test(x, y) works in design coords.
function scan(x0, y0, x1, y1, col, test) {
  const sx0 = Math.max(0, Math.floor(x0 * SS)), sx1 = Math.min(IW - 1, Math.ceil(x1 * SS));
  const sy0 = Math.max(0, Math.floor(y0 * SS)), sy1 = Math.min(IH - 1, Math.ceil(y1 * SS));
  for (let sy = sy0; sy <= sy1; sy++) {
    const y = (sy + 0.5) / SS;
    let i = (sy * IW + sx0) * 4;
    for (let sx = sx0; sx <= sx1; sx++, i += 4) {
      if (test((sx + 0.5) / SS, y)) blend(i, col);
    }
  }
}

function disc(cx, cy, r, col) {
  scan(cx - r, cy - r, cx + r, cy + r, col, (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r);
}

function ell(cx, cy, rx, ry, rot, col) {
  const m = Math.max(rx, ry);
  const cs = Math.cos(-rot), sn = Math.sin(-rot);
  scan(cx - m, cy - m, cx + m, cy + m, col, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const u = (dx * cs - dy * sn) / rx, v = (dx * sn + dy * cs) / ry;
    return u * u + v * v <= 1;
  });
}

// Elliptical ring band (for the slipped collar).
function ellRing(cx, cy, rx, ry, rot, w, col) {
  const m = Math.max(rx, ry) + w;
  const cs = Math.cos(-rot), sn = Math.sin(-rot);
  scan(cx - m, cy - m, cx + m, cy + m, col, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const u = (dx * cs - dy * sn) / rx, v = (dx * sn + dy * cs) / ry;
    const d = Math.sqrt(u * u + v * v);
    return Math.abs(d - 1) * Math.min(rx, ry) <= w / 2;
  });
}

function capsule(x1, y1, x2, y2, w, col) {
  const r = w / 2, dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy || 1;
  scan(Math.min(x1, x2) - r, Math.min(y1, y2) - r, Math.max(x1, x2) + r, Math.max(y1, y2) + r, col,
    (x, y) => {
      let t = ((x - x1) * dx + (y - y1) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const ex = x1 + t * dx - x, ey = y1 + t * dy - y;
      return ex * ex + ey * ey <= r * r;
    });
}

function stroke(pts, w, col) {
  for (let i = 0; i + 1 < pts.length; i++)
    capsule(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, col);
}

// Smooth curve through control points (Catmull-Rom), stroked.
function curve(pts, w, col) {
  const p = [pts[0], ...pts, pts[pts.length - 1]];
  const out = [];
  for (let i = 1; i + 2 < p.length; i++) {
    for (let s = 0; s < 14; s++) {
      const t = s / 14, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((k) => 0.5 * (
        2 * p[i][k] + (-p[i - 1][k] + p[i + 1][k]) * t +
        (2 * p[i - 1][k] - 5 * p[i][k] + 4 * p[i + 1][k] - p[i + 2][k]) * t2 +
        (-p[i - 1][k] + 3 * p[i][k] - 3 * p[i + 1][k] + p[i + 2][k]) * t3)));
    }
  }
  out.push(pts[pts.length - 1]);
  stroke(out, w, col);
}

function poly(pts, col) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  scan(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), col, (x, y) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  });
}

// Rounded rectangle, optionally rotated about its centre.
function rrect(cx, cy, w, h, r, rot, col) {
  const m = Math.hypot(w, h) / 2;
  const cs = Math.cos(-rot), sn = Math.sin(-rot);
  scan(cx - m, cy - m, cx + m, cy + m, col, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const u = Math.abs(dx * cs - dy * sn) - (w / 2 - r);
    const v = Math.abs(dx * sn + dy * cs) - (h / 2 - r);
    const ax = Math.max(u, 0), ay = Math.max(v, 0);
    return Math.hypot(ax, ay) + Math.min(Math.max(u, v), 0) <= r;
  });
}

// Arc stroke: angles in radians, 0 = east, positive clockwise (y down).
function arc(cx, cy, r, a0, a1, w, col) {
  const pts = [];
  const n = Math.max(8, Math.floor(Math.abs(a1 - a0) * r / 6));
  for (let i = 0; i <= n; i++) {
    const a = a0 + (a1 - a0) * (i / n);
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  stroke(pts, w, col);
}

// Deterministic pseudo-random for stars and snowfall.
let seed = 20261224;
function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }

// ---------- background: Christmas Eve ----------
function background() {
  // sky gradient, three stops
  for (let sy = 0; sy < IH; sy++) {
    const t = sy / IH;
    const [a, b, u] = t < 0.45 ? [C.skyTop, C.skyMid, t / 0.45] : [C.skyMid, C.skyLow, (t - 0.45) / 0.55];
    const r = a[0] + (b[0] - a[0]) * u, g = a[1] + (b[1] - a[1]) * u, bl = a[2] + (b[2] - a[2]) * u;
    let i = sy * IW * 4;
    for (let sx = 0; sx < IW; sx++, i += 4) { px[i] = r; px[i + 1] = g; px[i + 2] = bl; px[i + 3] = 255; }
  }
  // stars
  for (let s = 0; s < 170; s++) {
    const x = rnd() * W, y = rnd() * 560, r = 1 + rnd() * 2.4;
    disc(x, y, r, [255, 250, 230, 0.45 + rnd() * 0.55]);
    if (rnd() < 0.14) { // sparkle cross
      capsule(x - 9, y, x + 9, y, 2.4, [255, 250, 230, 0.8]);
      capsule(x, y - 9, x, y + 9, 2.4, [255, 250, 230, 0.8]);
    }
  }
  // moon with a soft halo, top left
  disc(138, 132, 104, [250, 240, 200, 0.10]);
  disc(138, 132, 64, C.moon);
  disc(116, 112, 13, C.moonShade); disc(160, 152, 10, C.moonShade); disc(146, 104, 7, C.moonShade);
  // distant hills
  ell(180, 760, 520, 210, 0, C.hillFar);
  ell(880, 780, 560, 230, 0, C.hillFar);
  ell(520, 830, 700, 230, 0, C.hillNear);
  // pine silhouettes on the hills
  pine(52, 690, 150); pine(118, 716, 104); pine(968, 700, 168); pine(902, 730, 108);
  pine(330, 668, 74); pine(716, 656, 66);
  // snow field
  ell(512, 1180, 980, 500, 0, C.snow);
  ell(240, 1010, 420, 90, 0, C.snowShade);
  ell(880, 1030, 380, 80, 0, C.snowShade);
  // a few drifts
  ell(120, 880, 150, 34, 0, [255, 255, 255]);
  ell(940, 900, 170, 38, 0, [255, 255, 255]);
}

function pine(x, baseY, h) {
  const w = h * 0.62;
  capsule(x, baseY, x, baseY - h * 0.16, h * 0.07, C.trunk);
  for (let i = 0; i < 3; i++) {
    const yb = baseY - h * (0.10 + i * 0.26), yt = yb - h * 0.42, ww = w * (1 - i * 0.24);
    poly([[x - ww / 2, yb], [x + ww / 2, yb], [x, yt]], i % 2 ? C.pine : C.pineDark);
    poly([[x - ww * 0.30, yb - h * 0.10], [x + ww * 0.30, yb - h * 0.10], [x, yt + h * 0.03]],
      [240, 248, 255, 0.75]); // snow dusting
  }
}

// ---------- the waiting sleigh (right, behind Santa) ----------
function gift(x, y, w, h, box, ribbon, rot = 0) {
  rrect(x, y, w, h, 6, rot, C.outline);
  rrect(x, y, w - 7, h - 7, 5, rot, box);
  capsule(x - Math.sin(rot) * h / 2, y - Math.cos(rot) * h / 2,
          x + Math.sin(rot) * h / 2, y + Math.cos(rot) * h / 2, 11, ribbon);
  capsule(x - Math.cos(rot) * w / 2, y + Math.sin(rot) * w / 2,
          x + Math.cos(rot) * w / 2, y - Math.sin(rot) * w / 2, 11, ribbon);
}

function sleigh() {
  ell(845, 788, 215, 34, 0, C.shadow);
  // sack of gifts, bulging over the back
  ell(888, 468, 112, 128, 0.12, C.outline);
  ell(888, 468, 103, 119, 0.12, C.sack);
  ell(852, 430, 58, 74, 0.3, C.sackDark);
  gift(838, 352, 84, 72, C.teal, C.gold, -0.18);
  gift(928, 366, 72, 88, C.purple, C.cream, 0.22);
  gift(884, 322, 58, 52, C.noseRed, C.fur, 0.06);
  // candy cane poking out of the sack
  curve([[952, 430], [966, 372], [950, 336], [922, 344]], 17, C.fur);
  curve([[960, 404], [966, 378]], 17, C.noseRed);
  curve([[958, 356], [944, 340]], 17, C.noseRed);
  // sack tie
  capsule(852, 372, 924, 388, 20, C.goldDark);
  disc(888, 380, 17, C.gold);
  // runners: long gold blades, curled up at the front (left)
  curve([[706, 688], [676, 736], [706, 768], [830, 778], [966, 770]], 19, C.goldDark);
  curve([[706, 688], [676, 736], [706, 768], [830, 778], [966, 770]], 11, C.gold);
  arc(724, 706, 36, Math.PI * 0.5, Math.PI * 1.9, 16, C.goldDark);
  arc(724, 706, 36, Math.PI * 0.5, Math.PI * 1.9, 9, C.gold);
  // struts
  capsule(770, 700, 762, 766, 13, C.goldDark);
  capsule(905, 700, 912, 764, 13, C.goldDark);
  // body: high curved back at the right, swooping down to the front
  poly([[716, 618], [760, 566], [880, 548], [958, 520], [978, 560], [968, 668],
        [920, 706], [780, 710], [724, 678]], C.outline);
  poly([[726, 620], [766, 576], [878, 558], [950, 532], [966, 562], [956, 660],
        [914, 694], [784, 698], [734, 670]], C.sleigh);
  ell(852, 632, 104, 44, -0.03, C.sleighDark);          // side panel
  arc(852, 632, 30, 0, Math.PI * 2, 8, C.gold);          // painted swirl
  arc(852, 632, 15, 0, Math.PI * 2, 7, C.gold);
  curve([[730, 614], [800, 572], [920, 548], [962, 536]], 13, C.gold); // top trim
  gift(790, 560, 62, 54, C.gold, C.noseRed, -0.1);       // one gift up front
  // warm lantern hanging off the sleigh's back corner
  disc(962, 606, 52, [255, 196, 80, 0.30]);
  capsule(950, 556, 960, 580, 7, C.ink);
  rrect(962, 606, 42, 54, 10, 0, C.ink);
  rrect(962, 606, 32, 44, 8, 0, C.warm);
  disc(962, 606, 11, [255, 244, 196]);
}

// ---------- Santa: hands on hips, foot tapping, waiting ----------
function santa() {
  const x = 722;
  ell(x, 822, 105, 24, 0, C.shadow);
  // legs; the left boot is up on its toe, tapping
  capsule(x - 34, 700, x - 52, 788, 46, C.santaDark);
  capsule(x + 36, 700, x + 44, 796, 46, C.santaRed);
  ell(x + 58, 806, 40, 17, 0, C.boot);                    // planted boot
  ell(x - 66, 782, 38, 16, -0.5, C.boot);                 // tapping boot, toe down
  arc(x - 108, 806, 26, Math.PI * 1.05, Math.PI * 1.55, 7, [90, 130, 190, 0.8]);
  arc(x - 116, 812, 42, Math.PI * 1.08, Math.PI * 1.5, 7, [90, 130, 190, 0.55]);
  ell(x - 96, 820, 26, 10, 0, [255, 255, 255, 0.9]);      // kicked-up snow
  // coat: round belly
  ell(x, 606, 102, 132, 0, C.outline);
  ell(x, 606, 94, 124, 0, C.santaRed);
  ell(x, 724, 96, 26, 0, C.fur);                          // fur hem
  capsule(x, 500, x, 716, 30, C.fur);                     // fur front
  rrect(x, 646, 178, 40, 12, 0, C.boot);                  // belt
  rrect(x, 646, 54, 46, 8, 0, C.gold);                    // buckle
  rrect(x, 646, 34, 28, 5, 0, C.boot);
  // arms akimbo: elbows out, mittens planted on hips
  capsule(x - 78, 528, x - 138, 614, 52, C.outline);
  capsule(x - 78, 528, x - 138, 614, 44, C.santaRed);
  capsule(x - 138, 614, x - 76, 668, 46, C.outline);
  capsule(x - 138, 614, x - 76, 668, 38, C.santaRed);
  capsule(x + 78, 528, x + 138, 614, 52, C.outline);
  capsule(x + 78, 528, x + 138, 614, 44, C.santaRed);
  capsule(x + 138, 614, x + 76, 668, 46, C.outline);
  capsule(x + 138, 614, x + 76, 668, 38, C.santaDark);
  disc(x - 88, 652, 27, C.fur); disc(x + 88, 652, 27, C.fur);   // cuffs
  disc(x - 72, 672, 24, [38, 92, 66]); disc(x + 72, 672, 24, [38, 92, 66]); // mittens
  // beard first, then face over it
  poly([[x - 74, 452], [x + 74, 452], [x + 52, 566], [x, 606], [x - 52, 566]], C.fur);
  ell(x, 488, 76, 72, 0, C.fur);
  disc(x, 428, 63, C.skin);
  ell(x - 30, 478, 34, 17, 0.35, C.fur);                  // moustache
  ell(x + 30, 478, 34, 17, -0.35, C.fur);
  disc(x - 4, 462, 15, C.pink);                           // nose, turned toward the reindeer
  disc(x - 46, 452, 15, [244, 150, 150, 0.55]);           // cheeks
  disc(x + 42, 452, 15, [244, 150, 150, 0.55]);
  // eyes glancing left and down at the sleeper; flat, unimpressed mouth
  disc(x - 33, 438, 7, C.ink); disc(x + 15, 438, 7, C.ink);
  capsule(x - 44, 414, x - 12, 406, 9, C.fur);            // raised brows
  capsule(x + 8, 406, x + 40, 414, 9, C.fur);
  capsule(x - 18, 502, x + 16, 502, 8, C.ink);            // mouth: a straight line
  // hat: tall cone flopped to his left, clear against the sky
  poly([[x - 64, 404], [x + 60, 398], [x - 6, 292], [x - 96, 330], [x - 52, 368]], C.outline);
  poly([[x - 56, 402], [x + 52, 396], [x - 8, 304], [x - 86, 334], [x - 46, 366]], C.santaRed);
  rrect(x - 2, 398, 140, 36, 17, -0.03, C.fur);           // brim
  disc(x - 94, 340, 24, C.fur);                           // pompom
}

// ---------- the reindeer: flat on his back, legs in the air ----------
function leg(bx, by, kx, ky, hx, hy, w, col) {
  capsule(bx, by, kx, ky, w + 9, C.outline);
  capsule(kx, ky, hx, hy, w - 6, C.outline);
  capsule(bx, by, kx, ky, w, col);
  capsule(kx, ky, hx, hy, w - 14, col);
  // cloven hoof: two dark toes
  ell(hx - 13, hy - 8, 17, 22, 0.5, C.hoof);
  ell(hx + 14, hy - 10, 17, 22, -0.4, C.hoof);
}

function antler(bx, by, dir) {
  const beam = [[bx, by], [bx + 46 * dir, by - 70], [bx + 102 * dir, by - 112], [bx + 142 * dir, by - 120]];
  curve(beam, 21, C.outline);
  curve(beam, 14, C.antler);
  const tines = [
    [[bx + 30 * dir, by - 50], [bx + 26 * dir, by - 112]],
    [[bx + 74 * dir, by - 94], [bx + 84 * dir, by - 158]],
    [[bx + 114 * dir, by - 114], [bx + 140 * dir, by - 164]],
    [[bx + 12 * dir, by - 22], [bx - 20 * dir, by - 68]],
  ];
  for (const [a, b] of tines) { capsule(a[0], a[1], b[0], b[1], 15, C.outline); capsule(a[0], a[1], b[0], b[1], 9, C.antler); }
}

function bell(x, y, r) {
  disc(x, y, r, C.goldDark);
  disc(x - r * 0.25, y - r * 0.25, r * 0.72, C.gold);
  capsule(x - r * 0.55, y + r * 0.45, x + r * 0.55, y + r * 0.45, 4.5, C.ink);
  disc(x, y + r * 0.45, 4, C.ink);
}

function reindeer() {
  ell(368, 912, 330, 52, 0, C.shadow);
  // far legs first (darker), kicked up in the air
  leg(308, 668, 296, 516, 362, 446, 50, C.coatFar);
  leg(528, 656, 566, 504, 508, 432, 50, C.coatFar);
  // tail, flopped onto the snow
  ell(648, 762, 44, 30, 0.7, C.outline);
  ell(648, 762, 37, 24, 0.7, C.cream);
  // body: one big horizontal barrel, belly to the sky
  ell(368, 748, 302, 178, -0.07, C.outline);
  ell(368, 748, 290, 167, -0.07, C.coat);
  ell(392, 706, 212, 116, -0.07, C.cream);                // pale belly patch
  ell(392, 690, 150, 76, -0.07, [250, 236, 208]);         // belly highlight
  // near legs, also in the air, hooves flopped
  leg(420, 688, 398, 536, 472, 468, 56, C.coat);
  leg(606, 680, 656, 532, 596, 458, 56, C.coat);
  // neck + head, flopped sideways onto the snow
  capsule(196, 716, 178, 632, 138, C.outline);
  capsule(196, 716, 178, 632, 126, C.coat);
  antler(238, 540, 1);                                    // far antler sprawls right
  antler(150, 528, -1);                                   // near antler sprawls left
  ell(282, 566, 52, 26, 0.9, C.outline);                   // far ear
  ell(282, 566, 44, 19, 0.9, C.coatDark);
  ell(176, 618, 122, 106, 0.32, C.outline);                // head
  ell(176, 618, 112, 97, 0.32, C.coat);
  ell(268, 588, 56, 27, 1.15, C.outline);                   // near ear, flopped flat
  ell(268, 588, 48, 20, 1.15, C.coat);
  ell(268, 592, 32, 11, 1.15, C.pink);
  // muzzle + big red nose
  ell(96, 672, 76, 54, 0.45, C.outline);
  ell(96, 672, 68, 47, 0.45, C.muzzle);
  disc(46, 696, 31, C.outline);
  disc(46, 696, 27, C.noseRed);
  disc(37, 686, 9, [255, 170, 160]);
  // snore bubble swelling from the nose
  disc(30, 648, 17, [210, 232, 255, 0.4]);
  disc(24, 642, 6, [255, 255, 255, 0.75]);
  // closed eye, relaxed brow, open snoring mouth, tongue out
  arc(196, 596, 30, Math.PI * 0.12, Math.PI * 0.88, 10, C.ink);
  capsule(168, 556, 222, 548, 9, C.coatDark);
  disc(150, 662, 20, [244, 150, 150, 0.6]);               // cheek
  ell(122, 726, 30, 21, 0.4, C.ink);                       // open mouth
  ell(104, 748, 26, 14, 0.7, C.pink);                      // tongue lolling out
  // ---- harness, half on ----
  // collar slipped sideways around the neck, bells dangling
  ell(266, 684, 44, 80, 0.55, C.coat);                     // neck inside the collar
  ellRing(266, 684, 50, 86, 0.55, 31, C.outline);
  ellRing(266, 684, 50, 86, 0.55, 23, C.harness);
  bell(226, 756, 18); bell(272, 778, 20); bell(320, 762, 18);
  // belly strap, buckle undone, loose end trailing off into the snow
  capsule(452, 606, 540, 822, 40, C.outline);
  capsule(452, 606, 540, 822, 31, C.harness);
  bell(478, 676, 17); bell(506, 756, 17);
  rrect(496, 716, 58, 48, 9, 0.42, C.gold);                // buckle frame
  rrect(496, 716, 38, 29, 6, 0.42, C.cream);
  curve([[528, 806], [606, 862], [690, 884], [764, 872]], 30, C.outline);
  curve([[528, 806], [606, 862], [690, 884], [764, 872]], 21, C.harnessDark);
  rrect(786, 870, 52, 40, 8, 0.1, C.gold);                 // the other buckle half, in the snow
  rrect(786, 870, 33, 23, 5, 0.1, C.snow);
}

// Slack reins, drawn before Santa so he stands in front of them:
// collar -> sagging right down into the snow -> the sleigh's front tip.
function reins() {
  curve([[312, 716], [430, 852], [570, 882], [676, 748], [726, 622]], 13, C.harnessDark);
  curve([[328, 742], [450, 876], [590, 900], [692, 768], [740, 640]], 11, C.harness);
}

// ---------- the ignored alarm clock, ringing by his ear ----------
function alarmClock() {
  const x = 262, y = 898;
  ell(x, y + 52, 62, 14, 0, C.shadow);
  capsule(x - 34, y + 34, x - 48, y + 58, 11, C.ink);     // feet
  capsule(x + 34, y + 34, x + 48, y + 58, 11, C.ink);
  disc(x - 40, y - 44, 21, C.goldDark);                   // bells
  disc(x + 40, y - 44, 21, C.goldDark);
  capsule(x - 40, y - 40, x - 18, y - 22, 8, C.ink);
  capsule(x + 40, y - 40, x + 18, y - 22, 8, C.ink);
  disc(x, y - 56, 10, C.gold);                            // hammer
  disc(x, y, 54, C.outline);
  disc(x, y, 49, C.noseRed);
  disc(x, y, 40, C.fur);                                  // face
  for (let i = 0; i < 12; i++) {                          // hour ticks, no numerals
    const a = (i / 12) * Math.PI * 2;
    disc(x + 33 * Math.cos(a), y + 33 * Math.sin(a), i % 3 === 0 ? 4 : 2.4, C.ink);
  }
  capsule(x, y, x + 4, y - 28, 8, C.ink);                 // hands: nearly go-time
  capsule(x, y, x + 26, y + 8, 8, C.ink);
  disc(x, y, 6, C.noseRed);
  // ringing motion arcs
  arc(x - 66, y - 34, 30, Math.PI * 0.75, Math.PI * 1.45, 7, [255, 206, 92, 0.95]);
  arc(x + 66, y - 34, 30, Math.PI * 1.55, Math.PI * 2.25, 7, [255, 206, 92, 0.95]);
  arc(x - 78, y - 30, 46, Math.PI * 0.8, Math.PI * 1.4, 6, [255, 206, 92, 0.6]);
  arc(x + 78, y - 30, 46, Math.PI * 1.6, Math.PI * 2.2, 6, [255, 206, 92, 0.6]);
}

// Zzz drifting up from the sleeper
function zzz(x, y, s, col) {
  stroke([[x, y], [x + s, y], [x, y + s * 1.15], [x + s, y + s * 1.15]], s * 0.24, col);
}

function foreground() {
  zzz(222, 452, 34, [206, 228, 255, 0.85]);
  zzz(272, 366, 48, [206, 228, 255, 0.92]);
  zzz(336, 262, 66, C.zzz);
  // footprints from the sleigh to Santa to the reindeer
  for (const [x, y, r] of [[640, 848, 0.4], [596, 868, -0.3], [820, 830, 0.3], [866, 852, -0.4]])
    ell(x, y, 17, 9, r, C.snowShade);
  // falling snow
  for (let i = 0; i < 130; i++)
    disc(rnd() * W, rnd() * H, 1.6 + rnd() * 3.4, [255, 255, 255, 0.35 + rnd() * 0.5]);
  // sparkles on the snowfield
  for (let i = 0; i < 18; i++) {
    const x = rnd() * W, y = 760 + rnd() * 240;
    capsule(x - 7, y, x + 7, y, 2.2, [255, 255, 255, 0.85]);
    capsule(x, y - 7, x, y + 7, 2.2, [255, 255, 255, 0.85]);
  }
}

// ---------- PNG writer (own encoder, Paeth-filtered) ----------
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function encodePNG() {
  // box-downsample the supersampled buffer
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    for (let k = 0; k < 4; k++) {
      let sum = 0;
      for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++)
        sum += px[((y * SS + dy) * IW + x * SS + dx) * 4 + k];
      img[o + k] = sum / (SS * SS);
    }
  }
  const stride = W * 4;
  const raw = Buffer.alloc((stride + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (stride + 1)] = 4; // Paeth
    for (let i = 0; i < stride; i++) {
      const cur = img[y * stride + i];
      const left = i >= 4 ? img[y * stride + i - 4] : 0;
      const up = y > 0 ? img[(y - 1) * stride + i] : 0;
      const upLeft = y > 0 && i >= 4 ? img[(y - 1) * stride + i - 4] : 0;
      raw[y * (stride + 1) + 1 + i] = (cur - paeth(left, up, upLeft)) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- compose + write ----------
background();
sleigh();
reins();
santa();
reindeer();
alarmClock();
foreground();

const outPath = process.env.ENTRY_PATH || "/output/entry.png";
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, encodePNG());
