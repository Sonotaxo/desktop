import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const HSL_TOKEN_REGEX =
  /--([a-z0-9-]+)\s*:\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%\s*;/gi;

function parseCssHslTokens(css: string): Map<string, RgbColor> {
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  if (!rootMatch) {
    throw new Error("Could not locate :root block in src/renderer/index.css");
  }

  const tokens = new Map<string, RgbColor>();
  const rootBlock = rootMatch[1];

  for (const match of rootBlock.matchAll(HSL_TOKEN_REGEX)) {
    const [, name, hRaw, sRaw, lRaw] = match;
    tokens.set(`--${name}`, hslToRgb(Number(hRaw), Number(sRaw), Number(lRaw)));
  }

  return tokens;
}

function hslToRgb(h: number, sPercent: number, lPercent: number): RgbColor {
  const s = sPercent / 100;
  const l = lPercent / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hPrime = (h % 360) / 60;
  const x = c * (1 - Math.abs((hPrime % 2) - 1));

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hPrime >= 0 && hPrime < 1) {
    [r1, g1, b1] = [c, x, 0];
  } else if (hPrime >= 1 && hPrime < 2) {
    [r1, g1, b1] = [x, c, 0];
  } else if (hPrime >= 2 && hPrime < 3) {
    [r1, g1, b1] = [0, c, x];
  } else if (hPrime >= 3 && hPrime < 4) {
    [r1, g1, b1] = [0, x, c];
  } else if (hPrime >= 4 && hPrime < 5) {
    [r1, g1, b1] = [x, 0, c];
  } else {
    [r1, g1, b1] = [c, 0, x];
  }

  const m = l - c / 2;
  return {
    r: r1 + m,
    g: g1 + m,
    b: b1 + m,
  };
}

function compositeOver(foreground: RgbColor, alpha: number, background: RgbColor): RgbColor {
  return {
    r: foreground.r * alpha + background.r * (1 - alpha),
    g: foreground.g * alpha + background.g * (1 - alpha),
    b: foreground.b * alpha + background.b * (1 - alpha),
  };
}

function linearizeChannel(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

function relativeLuminance(color: RgbColor): number {
  return (
    0.2126 * linearizeChannel(color.r) +
    0.7152 * linearizeChannel(color.g) +
    0.0722 * linearizeChannel(color.b)
  );
}

function contrastRatio(colorA: RgbColor, colorB: RgbColor): number {
  const lumA = relativeLuminance(colorA);
  const lumB = relativeLuminance(colorB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Dark theme CSS token WCAG 2.2 AA contrast", () => {
  const indexCss = readFileSync(resolve(__dirname, "../renderer/index.css"), "utf8");
  const tokens = parseCssHslTokens(indexCss);

  function getToken(name: string): RgbColor {
    const color = tokens.get(name);
    if (!color) {
      throw new Error(`Missing HSL token ${name} in src/renderer/index.css`);
    }
    return color;
  }

  const background = getToken("--background");
  const card = getToken("--card");
  const cardHeader = getToken("--card-header");
  const muted = getToken("--muted");
  const secondary = getToken("--secondary");
  const primary = getToken("--primary");
  const primaryForeground = getToken("--primary-foreground");
  const destructive = getToken("--destructive");
  const destructiveForeground = getToken("--destructive-foreground");
  const mutedForeground = getToken("--muted-foreground");
  const border = getToken("--border");
  const input = getToken("--input");
  const ring = getToken("--ring");
  const sidebarBackground = getToken("--sidebar-background");
  const sidebarPrimary = getToken("--sidebar-primary");
  const sidebarPrimaryForeground = getToken("--sidebar-primary-foreground");
  const sidebarBorder = getToken("--sidebar-border");
  const sidebarRing = getToken("--sidebar-ring");

  const textPairings: Array<{ name: string; foreground: RgbColor; background: RgbColor }> = [
    // Primary text & links on dark surfaces and tinted containers
    { name: "--primary on --background", foreground: primary, background },
    { name: "--primary on --card", foreground: primary, background: card },
    { name: "--primary on --muted (NotFound link)", foreground: primary, background: muted },
    {
      name: "--primary on bg-primary/5 over --background",
      foreground: primary,
      background: compositeOver(primary, 0.05, background),
    },
    {
      name: "--primary on bg-primary/20 over --card",
      foreground: primary,
      background: compositeOver(primary, 0.2, card),
    },
    {
      name: "--primary on bg-primary/20 over bg-secondary/50 over --card",
      foreground: primary,
      background: compositeOver(primary, 0.2, compositeOver(secondary, 0.5, card)),
    },
    // Solid primary buttons (default and hover)
    {
      name: "--primary-foreground on --primary (solid primary button)",
      foreground: primaryForeground,
      background: primary,
    },
    {
      name: "--primary-foreground on bg-primary/90 over --background (hover)",
      foreground: primaryForeground,
      background: compositeOver(primary, 0.9, background),
    },
    {
      name: "--primary-foreground on bg-primary/90 over --card (hover)",
      foreground: primaryForeground,
      background: compositeOver(primary, 0.9, card),
    },
    // Destructive text, badges, and error alerts
    { name: "--destructive on --background", foreground: destructive, background },
    { name: "--destructive on --card", foreground: destructive, background: card },
    { name: "--destructive on --card-header", foreground: destructive, background: cardHeader },
    {
      name: "--destructive on bg-destructive/5 over --background (ErrorBoundary)",
      foreground: destructive,
      background: compositeOver(destructive, 0.05, background),
    },
    {
      name: "--destructive on bg-destructive/20 over --card",
      foreground: destructive,
      background: compositeOver(destructive, 0.2, card),
    },
    {
      name: "--destructive on bg-destructive/20 over bg-secondary/30 over --card (ResultsView error badge)",
      foreground: destructive,
      background: compositeOver(destructive, 0.2, compositeOver(secondary, 0.3, card)),
    },
    // Solid destructive buttons (default and hover)
    {
      name: "--destructive-foreground on --destructive (solid destructive button)",
      foreground: destructiveForeground,
      background: destructive,
    },
    {
      name: "--destructive-foreground on bg-destructive/90 over --background (hover)",
      foreground: destructiveForeground,
      background: compositeOver(destructive, 0.9, background),
    },
    {
      name: "--destructive-foreground on bg-destructive/90 over --card (hover)",
      foreground: destructiveForeground,
      background: compositeOver(destructive, 0.9, card),
    },
    // Muted foreground text across dark surfaces
    { name: "--muted-foreground on --background", foreground: mutedForeground, background },
    { name: "--muted-foreground on --card", foreground: mutedForeground, background: card },
    {
      name: "--muted-foreground on --muted (NotFound subtitle)",
      foreground: mutedForeground,
      background: muted,
    },
    { name: "--muted-foreground on --secondary", foreground: mutedForeground, background: secondary },
    // Sidebar primary text and solid button
    {
      name: "--sidebar-primary on --sidebar-background",
      foreground: sidebarPrimary,
      background: sidebarBackground,
    },
    {
      name: "--sidebar-primary-foreground on --sidebar-primary",
      foreground: sidebarPrimaryForeground,
      background: sidebarPrimary,
    },
  ];

  const uiBoundaryPairings: Array<{ name: string; foreground: RgbColor; background: RgbColor }> = [
    // Card borders and dividers
    { name: "--border on --card", foreground: border, background: card },
    { name: "--border on --background", foreground: border, background },
    // Input borders, outline button borders, and unchecked Switch track
    { name: "--input on --card", foreground: input, background: card },
    { name: "--input on --background (and Switch thumb on unchecked track)", foreground: input, background },
    // Focus rings (WCAG 2.2 G195)
    { name: "--ring on --background", foreground: ring, background },
    { name: "--ring on --card", foreground: ring, background: card },
    // Sidebar border and focus ring
    { name: "--sidebar-border on --sidebar-background", foreground: sidebarBorder, background: sidebarBackground },
    { name: "--sidebar-ring on --sidebar-background", foreground: sidebarRing, background: sidebarBackground },
  ];

  it.each(textPairings)("meets WCAG 2.2 AA 4.5:1 text contrast for $name", ({ foreground, background: bg }) => {
    const ratio = contrastRatio(foreground, bg);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it.each(uiBoundaryPairings)(
    "meets WCAG 2.2 AA 3.0:1 non-text contrast for $name",
    ({ foreground, background: bg }) => {
      const ratio = contrastRatio(foreground, bg);
      expect(ratio).toBeGreaterThanOrEqual(3.0);
    },
  );
});
