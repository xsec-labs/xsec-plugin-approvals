import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// 宿主推送的主题变量名，与 Desktop go/internal/app/webplugins.go 的 themeVars 一致；两边要一起改。
const HOST_THEME_TOKENS = new Set([
  "window-background", "content-surface", "bg-subtle", "bg-hover", "text-primary", "text-secondary",
  "text-accent", "accent", "border-default", "border-subtle", "status-error", "status-success",
  "status-warning", "radius-md", "radius-lg", "space-1", "space-2", "space-3", "space-4", "space-5",
  "space-6", "on-primary", "on-accent", "focus", "radius-control", "radius-panel", "radius-popover",
  "control-height", "motion-state", "motion-popover", "motion-panel", "font-size-base", "font-scale",
  "color-mode", "density", "reduced-motion", "ui-density", "ui-font-size", "reduce-motion",
]);

const source = readFileSync(new URL("../com.xsec.desktop/frontend/index.js", import.meta.url), "utf8");

function templateBody(name) {
  const match = source.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\`;`));
  assert.ok(match, `${name} must be a template literal`);
  return match[1];
}

function parseDeclarations(body) {
  return body
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const colon = item.indexOf(":");
      return { property: item.slice(0, colon).trim(), value: item.slice(colon + 1).trim() };
    });
}

// 展开样式表：每条规则带上外层 @ 规则（如 @supports）作为 context，便于检查 color-mix 的守卫。
function parseRules(text, context = "") {
  const rules = [];
  let index = 0;
  while (index < text.length) {
    const open = text.indexOf("{", index);
    if (open < 0) break;
    const prelude = text.slice(index, open).trim();
    let depth = 1;
    let end = open + 1;
    while (depth > 0 && end < text.length) {
      if (text[end] === "{") depth += 1;
      else if (text[end] === "}") depth -= 1;
      end += 1;
    }
    const body = text.slice(open + 1, end - 1);
    if (prelude.startsWith("@")) rules.push(...parseRules(body, `${context}${prelude}`));
    else rules.push({ selector: prelude, context, declarations: parseDeclarations(body) });
    index = end;
  }
  return rules;
}

const css = `${templateBody("BASE_CSS")}\n${templateBody("VIEW_CSS")}`;
const rules = parseRules(css);
const declarations = rules.flatMap((rule) =>
  rule.declarations.map((declaration) => ({ ...declaration, selector: rule.selector, context: rule.context })),
);

test("styles read only Desktop host theme tokens", () => {
  const used = [...css.matchAll(/var\(--xsec-([a-z0-9-]+)/g)].map((match) => match[1]);
  assert.ok(used.length > 0, "styles should read host theme tokens");
  for (const name of used) assert.ok(HOST_THEME_TOKENS.has(name), `--xsec-${name} is not a host theme token`);
});

test("text-accent is a solid fill paired with on-primary text", () => {
  for (const declaration of declarations) {
    if (declaration.value.includes("var(--xsec-text-accent")) {
      assert.equal(declaration.property, "--primary", `${declaration.selector} reads text-accent as ${declaration.property}`);
    }
    if (declaration.value.includes("var(--primary")) {
      assert.ok(
        ["background", "background-color"].includes(declaration.property),
        `${declaration.selector} uses the text-accent fill as ${declaration.property}`,
      );
    }
  }
  for (const rule of rules) {
    const filled = rule.declarations.some(
      (declaration) => ["background", "background-color"].includes(declaration.property) && declaration.value.includes("var(--primary"),
    );
    if (filled) {
      assert.ok(
        rule.declarations.some((declaration) => declaration.property === "color" && declaration.value === "var(--on-primary)"),
        `${rule.selector} fills with text-accent but does not set on-primary text`,
      );
    }
  }
});

test("text colours and font sizes stay relative to the host theme", () => {
  for (const declaration of declarations) {
    if (declaration.property === "color") {
      assert.doesNotMatch(declaration.value, /#|\b(?:white|black)\b|rgba?\(|hsla?\(/, `${declaration.selector} sets a literal text colour`);
    }
    if (declaration.property === "font-size" || declaration.property === "font") {
      assert.doesNotMatch(declaration.value, /(?:^|\s)\d+(?:\.\d+)?px\b/, `${declaration.selector} sets a fixed px font size`);
    }
  }
});

test("color-mix stays behind @supports after a solid fallback, with no relative oklch", () => {
  assert.doesNotMatch(css, /oklch\(from/);
  for (const declaration of declarations) {
    if (!declaration.value.includes("color-mix(")) continue;
    assert.match(declaration.context, /^@supports \(color:color-mix\(/, `${declaration.selector} uses color-mix outside its @supports guard`);
    assert.ok(
      declarations.some(
        (solid) =>
          solid.selector === declaration.selector &&
          solid.property === declaration.property &&
          solid.context === "" &&
          !solid.value.includes("color-mix("),
      ),
      `${declaration.selector} has no solid ${declaration.property} before color-mix`,
    );
  }
});
