import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Liquid } from "liquidjs";
const root = "extensions/vsn-storefront";
const engine = new Liquid({
  root: `${root}/snippets`,
  extname: ".liquid",
  strictFilters: true,
});
// Shopify-only filters must run in Shopify; scalar fixtures never invoke them.
for (const name of ["metafield_tag", "image_url", "image_tag"])
  engine.registerFilter(name, () => {
    throw new Error(`${name} requires Shopify runtime verification`);
  });
const settings = {
  true_text: "Yes",
  false_text: "No",
  list_style: "plain",
  date_format: "%Y-%m-%d",
  link_text: "View",
  new_tab: true,
};
const value = (type, data) =>
  engine.renderFile("vsn-field-value", {
    field: { type, value: data },
    settings,
  });
const blocks = ["vsn-single-field", "vsn-specifications"];
blocks.push("vsn-reference-cards", "vsn-faq", "vsn-media");
engine.registerFilter("t", (key) => key);
engine.registerFilter("video_tag", () => {throw new Error("video_tag requires Shopify runtime verification");});
const schema = (name) =>
  JSON.parse(
    readFileSync(`${root}/blocks/${name}.liquid`, "utf8").match(
      /{% schema %}([\s\S]*?){% endschema %}/,
    )[1],
  );
async function renderBlock(name, overrides = {}, context = {}, omittedSettings = [], blockId = "test-1") {
  const defaults = Object.fromEntries(
    schema(name)
      .settings.filter((s) => s.id)
      .map((s) => [s.id, s.default]),
  );
  const source = readFileSync(`${root}/blocks/${name}.liquid`, "utf8").replace(
    /{% schema %}[\s\S]*?{% endschema %}/,
    "",
  );
  return engine.parseAndRender(source, {
    block: {
      id: blockId,
      settings: Object.fromEntries(
        Object.entries({ ...defaults, ...overrides }).filter(
          ([id]) => !omittedSettings.includes(id),
        ),
      ),
    },
    section: { id: "product-section" },
    request: { page_type: "product", design_mode: false },
    ...context,
  });
}
test("all five block schemas have unique settings and bounded valid range defaults", () => {
  for (const name of blocks) {
    const s = schema(name);
    assert.equal(s.target, "section");
    assert.equal(s.javascript, "vsn-metafields.js");
    const ids = s.settings.filter((x) => x.id).map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const x of s.settings.filter((x) => x.type === "range")) {
      assert.ok(x.default >= x.min && x.default <= x.max);
      assert.equal((x.default - x.min) % x.step, 0);
      assert.ok((x.max - x.min) / x.step <= 100);
    }
  }
});
test("text escapes HTML while multiline preserves line breaks", async () => {
  assert.equal(
    (await value("single_line_text_field", "<script>alert(1)</script>")).trim(),
    "&lt;script&gt;alert(1)&lt;/script&gt;",
  );
  assert.match(
    await value("multi_line_text_field", "a\nb"),
    /vsn-multiline.*a\nb/,
  );
});
test("false and zero render; unsupported lists and structured JSON produce no wrapper", async () => {
  assert.equal((await value("boolean", false)).trim(), "No");
  assert.equal((await value("number_integer", 0)).trim(), "0");
  assert.equal(
    (await value("list.metaobject_reference", [{ secret: "x" }])).trim(),
    "",
  );
  assert.equal((await value("json", { secret: "x" })).trim(), "");
});
test("lists preserve safe item ordering and references escape their caption", async () => {
  const list = await value("list.single_line_text_field", [
    "first",
    "<second>",
  ]);
  assert.match(list, /<li>first<\/li><li>&lt;second&gt;<\/li>/);
  assert.match(
    await value("product_reference", {
      title: "<Product>",
      url: "/products/test",
    }),
    /&lt;Product&gt;/,
  );
});
test("reference cards render only mapped supported public fields, escaping titles",async()=>{
  const metaobject={title:{type:"single_line_text_field",value:"<Title>"},description:{type:"multi_line_text_field",value:"Body"},link:{type:"url",value:"javascript:alert(1)"}};
  const product={id:1,metafields:{custom:{cards:{type:"list.metaobject_reference",value:[metaobject]}}}};
  const result=await renderBlock("vsn-reference-cards",{namespace:"custom",field_key:"cards"},{product});
  assert.match(result,/&lt;Title&gt;/);assert.match(result,/Body/);assert.doesNotMatch(result,/javascript|<Title>/);
  const hidden=await renderBlock("vsn-reference-cards",{namespace:"custom",field_key:"cards"},{product:{id:1,metafields:{custom:{cards:{type:"json",value:{secret:"x"}}}}}});
  assert.equal(hidden.trim(),"");
});
test("META-009 video renders native playback controls with autoplay disabled even for old disabled settings", async () => {
  const snippet = readFileSync("extensions/vsn-storefront/snippets/vsn-media-item.liquid", "utf8");
  const mediaSchema = schema("vsn-media");
  assert.ok(!mediaSchema.settings.some((s) => s.id === "controls"),
    "Do not offer a toggle that makes non-autoplay videos inaccessible");
  assert.match(snippet, /video_tag:\s*controls:\s*true/);
  assert.match(snippet, /autoplay:\s*false/);
  assert.doesNotMatch(snippet, /controls:\s*settings\.controls/);
  const product = {
    id: 401,
    metafields: { custom: { clip: {
      type: "file_reference", value: { media_type: "video", alt: "How it works" },
    } } },
  };
  // The Shopify video_tag filter itself must be exercised in a real theme;
  // this rendered path confirms the typed video reaches only that filter.
  await assert.rejects(
    renderBlock("vsn-media", { source: "product", namespace: "custom", field_key: "clip", controls: false }, { product }),
    /video_tag requires Shopify runtime verification/,
  );
});

test("META-009 reference-card images inherit merchant alt or card title, never raw HTML", () => {
  const snippet = readFileSync("extensions/vsn-storefront/snippets/vsn-reference-card.liquid", "utf8");
  assert.match(snippet, /assign card_image_alt = image_field\.value\.alt \| default: title_field\.value/);
  assert.match(snippet, /image_tag:[^\n]*alt: card_image_alt/);
  assert.match(snippet, /<h3>\{\{ title_field\.value \| escape \}\}<\/h3>/);
  assert.doesNotMatch(snippet, /alt:\s*image_field\.value\.alt/);
});

test("FAQ keeps semantic keyboard-operable disclosure and suppresses incomplete entries",async()=>{
  const product={id:1,metafields:{custom:{faq:{type:"list.metaobject_reference",value:[{question:{type:"single_line_text_field",value:"<Question>"},answer:{type:"multi_line_text_field",value:"Answer"}},{question:{type:"single_line_text_field",value:"Missing answer"}}]}}}};
  const result=await renderBlock("vsn-faq",{namespace:"custom",field_key:"faq",open_first:true},{product});
  assert.match(result,/<details[^>]*open/);assert.match(result,/<summary>&lt;Question&gt;<\/summary>/);assert.doesNotMatch(result,/Missing answer/);
});
test("specialized variant blocks retain empty refresh anchors and exclude arbitrary file URLs",async()=>{
  const product={id:1,selected_or_first_available_variant:{id:2,metafields:{}}};
  for(const block of ["vsn-reference-cards","vsn-faq","vsn-media"]){
    const result=await renderBlock(block,{source:"variant"},{product});
    assert.match(result,/data-vsn-source="variant"/);assert.match(result,/hidden/);
  }
  assert.equal((await renderBlock("vsn-media",{namespace:"custom",field_key:"media"},{product:{id:1,metafields:{custom:{media:{type:"url",value:"javascript:evil"}}}}})).trim(),"");
});
test("links reject javascript/protocol relative URLs and protect new tabs", async () => {
  for (const url of [
    "javascript:alert(1)",
    "//evil.example",
    "http://insecure.example",
    "/\\evil.example/path",
    "https://example.com\\@evil.example/path",
    "/\t/evil.example/path",
    "/\n/evil.example/path",
    "/\r/evil.example/path",
  ])
    assert.equal((await value("url", url)).trim(), "");
  const link = await value("url", 'https://example.com/?q="hello"');
  assert.match(link, /rel="noopener noreferrer"/);
  assert.match(link, /(?:&quot;|&#34;)hello(?:&quot;|&#34;)/);
});
test("safe links retain locale-relative paths and escape their captions", async () => {
  const output = await value("product_reference", { title: '<Product>', url: '/en/products/test?q="hello"' });
  assert.match(output, /href="\/en\/products\/test\?q=(?:&quot;|&#34;)hello/);
  assert.match(output, /&lt;Product&gt;/);
});
test("single block resolves selected variant without leaking another product", async () => {
  const product = {
    id: 1,
    metafields: {
      custom: {
        care: { type: "single_line_text_field", value: "Product value" },
      },
    },
    selected_or_first_available_variant: {
      id: 20,
      metafields: {
        custom: {
          care: { type: "single_line_text_field", value: "Variant value" },
        },
      },
    },
  };
  const result = await renderBlock(
    "vsn-single-field",
    { source: "variant", namespace: "custom", field_key: "care" },
    { product },
  );
  assert.match(result, /Variant value/);
  assert.doesNotMatch(result, /Product value/);
  assert.match(result, /data-vsn-track="true"/);
});
test("empty block hides and fallback/editor guidance is explicit", async () => {
  assert.equal(
    (
      await renderBlock(
        "vsn-single-field",
        { source: "product", field_key: "missing" },
        { product: { id: 1, metafields: {} } },
      )
    ).trim(),
    "",
  );
  assert.match(
    await renderBlock("vsn-single-field", {
      source: "product",
      field_key: "missing",
      fallback: "Nothing yet",
    }),
    /Nothing yet/,
  );
});
test("specifications preserve configured order and hide empty fields", async () => {
  const product = {
    id: 1,
    metafields: {
      custom: {
        one: { type: "number_integer", value: 0 },
        two: { type: "boolean", value: false },
      },
    },
  };
  const output = await renderBlock(
    "vsn-specifications",
    {
      source: "product",
      namespace: "custom",
      key_1: "two",
      label_1: "Second",
      key_2: "custom.one",
      label_2: "First",
      key_3: "missing",
      hide_empty: true,
    },
    { product },
  );
  assert.ok(output.indexOf("Second") < output.indexOf("First"));
  assert.match(output, />No</);
  assert.match(output, />0</);
  assert.doesNotMatch(output, /<dt>missing/);
});
test("META-006 Specifications trims pasted namespace and key whitespace without accepting malformed paths", async () => {
  const product = {
    id: 23,
    metafields: {
      custom: {
        material: { type: "single_line_text_field", value: "100% cotton" },
        stock: { type: "number_integer", value: 0 },
        enabled: { type: "boolean", value: false },
      },
    },
  };
  const html = await renderBlock("vsn-specifications", {
    source: "product", namespace: "  custom  ",
    key_1: "  material  ", label_1: "Material",
    key_2: " custom . stock ", label_2: "Stock",
    key_3: " custom . enabled ", label_3: "Enabled",
    key_4: "  custom..enabled  ", label_4: "Malformed",
    key_5: " . stock ", label_5: "Invalid namespace",
    hide_empty: false,
  }, { product });
  assert.match(html, /<dt>Material<\/dt><dd>100% cotton<\/dd>/);
  assert.match(html, /<dt>Stock<\/dt><dd>0<\/dd>/);
  assert.match(html, /<dt>Enabled<\/dt><dd>No<\/dd>/);
  assert.doesNotMatch(html, /Malformed|Invalid namespace/);
  assert.ok(html.indexOf("Material") < html.indexOf("Stock"));
  assert.ok(html.indexOf("Stock") < html.indexOf("Enabled"));
});

test("specifications reject malformed namespace.key identities", async () => {
  const product = { id: 1, metafields: {
    custom: { material: { type: "single_line_text_field", value: "Public value" } },
  } };
  const output = await renderBlock("vsn-specifications", {
    namespace: "custom",
    key_1: "custom.material.extra",
    label_1: "Malformed",
    key_2: ".material",
    label_2: "Empty namespace",
    key_3: "custom.material",
    label_3: "Valid",
    key_4: "material.",
    label_4: "Trailing dot",
    key_5: "custom.material.",
    label_5: "Trailing qualified dot",
    hide_empty: false,
  }, { product });
  assert.doesNotMatch(output, /Malformed|Empty namespace|Trailing dot|Trailing qualified dot/);
  assert.match(output, /<dt>Valid<\/dt><dd>Public value<\/dd>/);
});

test("specifications show the configured placeholder when empty rows are allowed", async () => {
  const output = await renderBlock(
    "vsn-specifications",
    {
      source: "product",
      namespace: "custom",
      key_1: "missing",
      label_1: "Missing field",
      hide_empty: false,
      empty_text: "Not provided",
    },
    { product: { id: 1, metafields: { custom: {} } } },
  );
  assert.match(output, /<dt>Missing field<\/dt><dd>Not provided<\/dd>/);
});

test("specifications fall back to an em dash for older blocks without empty row text", async () => {
  const output = await renderBlock(
    "vsn-specifications",
    {
      source: "product",
      namespace: "custom",
      key_1: "missing",
      label_1: "Missing field",
      hide_empty: false,
    },
    { product: { id: 1, metafields: { custom: {} } } },
    ["empty_text"],
  );
  assert.match(output, /<dt>Missing field<\/dt><dd>—<\/dd>/);
});

test("specifications show the placeholder for a present metafield with an empty value", async () => {
  const output = await renderBlock(
    "vsn-specifications",
    {
      source: "product",
      namespace: "custom",
      key_1: "material",
      label_1: "Material",
      hide_empty: false,
      empty_text: "Not provided",
    },
    {
      product: {
        id: 1,
        metafields: { custom: { material: { type: "single_line_text_field", value: "" } } },
      },
    },
  );
  assert.match(output, /<dt>Material<\/dt><dd>Not provided<\/dd>/);
});

test("specifications hide unsupported rendered values instead of showing empty rows", async () => {
  const product = {
    id: 1,
    metafields: { custom: {
      unsupported: { type: "json", value: { secret: "private" } },
      count: { type: "number_integer", value: 0 },
      enabled: { type: "boolean", value: false },
    } },
  };
  const output = await renderBlock("vsn-specifications", {
    namespace: "custom", key_1: "unsupported", key_2: "count", key_3: "enabled",
  }, { product });
  assert.doesNotMatch(output, /unsupported|private|<dd><\/dd>/);
  assert.match(output, /<dd>0<\/dd>/);
  assert.match(output, /<dd>No<\/dd>/);
});

test("META-009 FAQ open-first applies to first rendered valid answer, not first raw item", async () => {
  const list = [
    { question: { type: "single_line_text_field", value: "Missing answer" } },
    { question: { type: "single_line_text_field", value: "First valid question" }, answer: { type: "multi_line_text_field", value: "First answer" } },
    { question: { type: "single_line_text_field", value: "Second valid question" }, answer: { type: "multi_line_text_field", value: "Second answer" } },
  ];
  const product = { id: 1, metafields: { custom: {
    faq: { type: "list.metaobject_reference", value: list },
  } } };
  for (const open_first of [true, false]) {
    const html = await renderBlock("vsn-faq", {
      namespace: "custom", field_key: "faq", open_first,
    }, { product });
    assert.doesNotMatch(html, /Missing answer/);
    const disclosures = [...html.matchAll(/<details\b([^>]*)><summary>([^<]+)<\/summary>/g)];
    assert.equal(disclosures.length, 2);
    assert.equal(disclosures[0][2], "First valid question");
    assert.equal(disclosures[1][2], "Second valid question");
    assert.equal(/\bopen\b/.test(disclosures[0][1]), open_first);
    assert.equal(/\bopen\b/.test(disclosures[1][1]), false);
  }
});

test("META-006 Specifications retains exactly 45 merchant-editable settings", () => {
  const specificationSettings = schema("vsn-specifications").settings.filter((item) => item.id);
  assert.equal(specificationSettings.length, 45);
  assert.equal(new Set(specificationSettings.map((item) => item.id)).size, 45);
});

test("META-006 Specifications layouts, typography and formatting settings survive real Liquid rendering", async () => {
  const product = {
    id: 311,
    metafields: {
      custom: {
        weight: { type: "number_integer", value: 0 },
        enabled: { type: "boolean", value: false },
        material: { type: "single_line_text_field", value: "Cotton <Premium>" },
      },
    },
  };
  const baseSettings = {
    source: "product", namespace: "custom",
    key_1: "weight", label_1: "Weight",
    key_2: "enabled", label_2: "Enabled",
    key_3: "material", label_3: "Material",
    true_text: "Enabled", false_text: "Disabled",
    width: 650, padding: 20, mobile_padding: 14,
    margin_top: 12, margin_bottom: 24,
    alignment: "right", font_size: 19, mobile_size: 17,
    label_size: 18, label_weight: "700",
    background: "#fefefe", text_color: "#222222",
    label_color: "#333333", border_color: "#444444",
    border_width: 2, radius: 8, gap: 10,
    columns: "3", visibility: "mobile",
    hide_empty: true,
  };
  for (const layout of ["rows", "table", "cards"]) {
    const html = await renderBlock("vsn-specifications", {
      ...baseSettings, layout,
    }, { product });
    assert.match(html, new RegExp("vsn-metafield-block--" + layout));
    assert.match(html, /vsn-visibility--mobile/);
    assert.match(html, /data-vsn-columns="3"/);
    for (const [cssKey, value] of [
      ["width", "650px"], ["padding", "20px"],
      ["mobile-padding", "14px"], ["top", "12px"],
      ["bottom", "24px"], ["align", "right"],
      ["size", "19px"], ["mobile-size", "17px"],
      ["label-size", "18px"], ["label-weight", "700"],
      ["border-width", "2px"], ["radius", "8px"], ["gap", "10px"],
    ]) assert.ok(html.includes("--vsn-" + cssKey + ": " + value), cssKey);
    assert.ok(html.indexOf("Weight") < html.indexOf("Enabled"));
    assert.ok(html.indexOf("Enabled") < html.indexOf("Material"));
    assert.match(html, /<dt>Weight<\/dt><dd>0<\/dd>/);
    assert.match(html, /<dt>Enabled<\/dt><dd>Disabled<\/dd>/);
    assert.match(html, /Cotton &lt;Premium&gt;/);
    assert.doesNotMatch(html, /Cotton <Premium>|<script/);
    assert.equal((html.match(/class="vsn-metafield-block__row"/g) || []).length, 3);
  }
});

test("META-006 all 45 settings retain valid defaults, types and a defined input or rendering consumer", () => {
  const fields = schema("vsn-specifications").settings.filter((item) => item.id);
  assert.equal(fields.length, 45);
  const actualIds = fields.map((x) => x.id);
  const required = [
    "source", "source_product", "source_collection", "namespace",
    "key_1", "label_1", "key_5", "label_5",
    "hide_empty", "empty_text", "fallback", "layout", "columns",
    "alignment", "width", "padding", "mobile_padding", "visibility",
    "font_size", "mobile_size", "label_size", "label_weight",
    "true_text", "false_text", "date_format", "link_text", "new_tab",
    "list_style", "image_width",
  ];
  for (const name of required) assert.ok(actualIds.includes(name), name);
  const validTypes = new Set([
    "product", "collection", "text", "checkbox", "select",
    "range", "color",
  ]);
  for (const field of fields) {
    assert.ok(validTypes.has(field.type), field.id);
    assert.ok(field.label?.trim(), field.id + " lacks accessible label");
    if (field.type === "select") {
      assert.ok(field.options.some((option) => option.value === field.default), field.id);
    }
    if (field.type === "range") {
      assert.ok(Number.isFinite(field.default) && field.default >= field.min &&
        field.default <= field.max, field.id);
    }
  }
});

test("META-009 specialized blocks accept trimmed namespaced field identities and reject malformed keys", async () => {
  const product = {
    id: 411,
    metafields: { custom: {
      detail: { type: "single_line_text_field", value: "Public cotton" },
      cards: { type: "list.metaobject_reference", value: [
        { title: { type: "single_line_text_field", value: "Public title" } },
      ] },
      faq: { type: "list.metaobject_reference", value: [
        { question: { type: "single_line_text_field", value: "Safe question" },
          answer: { type: "multi_line_text_field", value: "Safe answer" } },
      ] },
      clip: { type: "file_reference", value: { media_type: "video" } },
    } },
  };
  for (const [name, key, text] of [
    ["vsn-single-field", "detail", "Public cotton"],
    ["vsn-reference-cards", "cards", "Public title"],
    ["vsn-faq", "faq", "Safe question"],
  ]) {
    const html = await renderBlock(name, {
      source: "product",
      namespace: "invalid_default",
      field_key: " custom . " + key + " ",
    }, { product });
    assert.match(html, new RegExp(text), name + " should render the selected public field");
    const simple = await renderBlock(name, {
      source: "product",
      namespace: " custom ",
      field_key: " " + key + " ",
    }, { product });
    assert.match(simple, new RegExp(text), name + " should support separately configured namespace/key");
    for (const bad of [" custom.."+key, "."+key, " custom. "]) {
      const invalid = await renderBlock(name, {
        source: "product", namespace: "custom", field_key: bad,
      }, { product });
      assert.doesNotMatch(invalid, new RegExp(text), name + " must reject malformed path");
    }
  }
  // The Liquid test engine intentionally prohibits Shopify-only video_tag.
  // Reaching that filter proves the media block resolves the typed source;
  // a real Shopify image/video rendering pass remains a separate gate.
  await assert.rejects(renderBlock("vsn-media", {
    source: "product",
    namespace: "invalid_default",
    field_key: " custom . clip ",
  }, { product }), /video_tag requires Shopify runtime verification/);
  for (const bad of [" custom..clip", ".clip", "custom. "]) {
    assert.equal((await renderBlock("vsn-media", {
      source: "product", namespace: "custom", field_key: bad,
    }, { product })).trim(), "");
  }
});

test("META-009 only variant-owned blocks opt in to product variant AJAX refresh", async () => {
  const product = {
    id: 101,
    selected_or_first_available_variant: { id: 202, metafields: {} },
    metafields: {},
  };
  const otherProduct = {
    id: 303,
    selected_or_first_available_variant: { id: 404, metafields: {} },
    metafields: {},
  };
  for (const block of blocks) {
    for (const source of ["auto", "product", "collection", "shop", "page"]) {
      const html = await renderBlock(block, { source }, {
        product,
        request: { page_type: "product", design_mode: true },
      });
      assert.match(html, /data-vsn-block/, block + " must render QA markup");
      assert.match(html, /data-vsn-track="false"/, block + " must not refresh non-variant " + source + " data");
    }
    const variantHtml = await renderBlock(block, { source: "variant" }, {
      product,
      request: { page_type: "product", design_mode: true },
    });
    assert.match(variantHtml, /data-vsn-track="true"/, block + " should track selected variant");

    const unrelated = await renderBlock(block, {
      source: "variant",
      source_product: otherProduct,
    }, {
      product,
      request: { page_type: "product", design_mode: true },
    });
    assert.match(unrelated, /data-vsn-track="false"/,
      block + " must not refresh another product's explicitly overridden variant");
  }
});

test("META-006 reference-card columns render in an inner responsive grid", async () => {
  const cards = ["Oak", "Pine", "Maple"].map((name) => ({
    title: { type: "single_line_text_field", value: name },
  }));
  const product = {
    id: 71,
    metafields: { custom: { cards: { type: "list.metaobject_reference", value: cards } } },
  };
  for (const columns of [1, 2, 3]) {
    const html = await renderBlock("vsn-reference-cards", {
      source: "product",
      namespace: "custom",
      field_key: "cards",
      columns,
    }, { product });
    assert.match(html, new RegExp('data-vsn-columns="' + columns + '"'));
    assert.match(html, /class="vsn-reference-cards__grid"/);
    assert.equal((html.match(/<article class="vsn-reference-card">/g) || []).length, 3);
    assert.ok(html.indexOf("Oak") < html.indexOf("Pine"));
    assert.ok(html.indexOf("Pine") < html.indexOf("Maple"));
    assert.equal((html.match(/class="vsn-reference-cards__grid"/g) || []).length, 1);
  }
});

test("META-006 theme grids reflow for the real section width rather than viewport only", () => {
  const css = readFileSync("extensions/vsn-storefront/assets/vsn-metafields.css", "utf8");
  const refSource = readFileSync("extensions/vsn-storefront/snippets/vsn-reference-cards-content.liquid", "utf8");
  const specSource = readFileSync("extensions/vsn-storefront/snippets/vsn-specifications-content.liquid", "utf8");
  assert.match(css, /\.vsn-metafield-block\s*\{[^}]*container-type:\s*inline-size/);
  assert.match(css, /@container \(max-width: 800px\)\s*\{[\s\S]*?data-vsn-columns="3"/);
  assert.match(css, /@container \(max-width: 560px\)\s*\{[\s\S]*?\.vsn-reference-cards\[data-vsn-columns\] \.vsn-reference-cards__grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /@container \(max-width: 560px\)\s*\{[\s\S]*?\.vsn-metafield-block__row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /@container \(max-width: 560px\)\s*\{[\s\S]*?\.vsn-metafield-block--cards \.vsn-metafield-block__rows\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /@media\(max-width:600px\)\s*\{\s*\.vsn-reference-cards__grid/);
  assert.match(refSource, /data-vsn-columns="\{\{ block\.settings\.columns/);
  assert.match(specSource, /data-vsn-columns="\{\{ block\.settings\.columns/);
  // The outer block must not itself be a grid: container-query rules cannot
  // query and resize the originating container, only its descendants.
  assert.doesNotMatch(css, /\.vsn-reference-cards\s*\{\s*display:\s*grid/);
});


test("storefront network access declares no external request origins", () => {
  for (const name of ["shopify.app.toml", "shopify.app.local.example.toml", "shopify.app.cloudflare-staging.toml", "shopify.app.cloudflare-production.toml"]) {
    const config = readFileSync(name, "utf8");
    const declaration = config.match(/^\[network_access\]\s*\n([\s\S]*?)(?=^\[|$)/m);
    assert.ok(declaration, name);
    assert.match(config, /^\[network_access\]\n(?:#[^\n]*\n)*allowed_sources = \[\]\s*$/m, name);
    assert.doesNotMatch(config, /^allowed_navigation_hosts\s*=/m, name);
    assert.doesNotMatch(config, /^\[app_proxy\]/m, name);
  }
  const script = readFileSync(`${root}/assets/vsn-metafields.js`, "utf8");
  assert.match(script, /const url = new URL\(location\.href\);\s*url\.searchParams\.set\(\x27variant\x27/);
  assert.match(script, /fetch\(url, \{ signal: controller\.signal, credentials: \x27same-origin\x27 \}\)/);
  assert.equal((script.match(/\bfetch\s*\(/g) ?? []).length, 1);
  assert.doesNotMatch(script, /https?:\/\/|XMLHttpRequest|WebSocket|EventSource|sendBeacon/);
  const media = readFileSync(`${root}/snippets/vsn-media-item.liquid`, "utf8");
  assert.match(media, /image_url/);
  assert.match(media, /video_tag/);
  assert.doesNotMatch(media, /<iframe|external_video_tag|https?:\/\//i);
});


test("META-009 specialized text settings reach the actual FAQ and reference-card content", async () => {
  const product = {
    id: 72,
    metafields: { custom: {
      faq: { type: "list.metaobject_reference", value: [{
        question: { type: "single_line_text_field", value: "Question" },
        answer: { type: "multi_line_text_field", value: "Answer" },
      }] },
      cards: { type: "list.metaobject_reference", value: [{
        title: { type: "single_line_text_field", value: "Card title" },
        description: { type: "multi_line_text_field", value: "Card body" },
      }] },
    } },
  };
  for (const [name, key, content] of [
    ["vsn-faq", "faq", /<summary>Question<\/summary>[\s\S]*Answer/],
    ["vsn-reference-cards", "cards", /<h3>Card title<\/h3>[\s\S]*Card body/],
  ]) {
    for (const [desktop, mobile] of [[12, 28], [32, 12], [19, 17]]) {
      const html = await renderBlock(name, {
        source: "product", namespace: "custom", field_key: key,
        font_size: desktop, mobile_size: mobile,
      }, { product });
      assert.match(html, content);
      assert.ok(html.includes("--vsn-size: " + desktop + "px;"));
      assert.ok(html.includes("--vsn-mobile-size: " + mobile + "px;"));
    }
  }
  const css = readFileSync(root + "/assets/vsn-metafields.css", "utf8");
  const selector = /\.vsn-reference-card,\s*\.vsn-faq-item summary,\s*\.vsn-faq-item > div/;
  const desktop = new RegExp(selector.source + "\\s*\\{[^}]*font-size:\\s*var\\(--vsn-size,\\s*16px\\)");
  const mobile = new RegExp("@media \\(max-width: 600px\\)\\s*\\{\\s*" + selector.source + "\\s*\\{[^}]*font-size:\\s*var\\(--vsn-mobile-size,\\s*16px\\)");
  assert.match(css, desktop);
  assert.match(css, mobile);
  assert.match(css, /\.vsn-reference-card h3\{[^}]*font:inherit/);
});


test("META-006 Specifications fallback uses the configured value typography without exposing hidden fields", async () => {
  const product = { id: 81, metafields: { custom: {
    private_data: { type: "json", value: { secret: "hidden content" } },
  } } };
  const settings = { source: "product", namespace: "custom", key_1: "private_data",
    fallback: "<Not available>", font_size: 28, mobile_size: 13 };
  const html = await renderBlock("vsn-specifications", settings, { product });
  assert.match(html, /<div class="vsn-metafield-block__value">&lt;Not available&gt;<\/div>/);
  assert.doesNotMatch(html, /hidden content|<Not available>|<dl\b/);
  assert.match(html, /--vsn-size: 28px;[^"]*--vsn-mobile-size: 13px;/);
  const editor = await renderBlock("vsn-specifications", { ...settings, fallback: "" }, {
    product, request: { page_type: "product", design_mode: true },
  });
  assert.match(editor, /<div class="vsn-metafield-block__value">Add field keys/);
  const empty = await renderBlock("vsn-specifications", { ...settings, fallback: "" }, { product });
  assert.equal(empty.trim(), "");
});

test("META-006 five ordered specifications render typed formats from the selected resource override", async () => {
  const product = { id: 81, metafields: { custom: {
    title: { type: "single_line_text_field", value: "Wrong product" },
  } } };
  const resource = { id: 82, metafields: {
    custom: {
      title: { type: "single_line_text_field", value: "Selected resource" },
      available: { type: "boolean", value: false },
      date: { type: "date", value: "2026-12-06" },
      link: { type: "url", value: "/en/pages/guide" },
    },
    other: { tags: { type: "list.single_line_text_field", value: ["First", "<Second>"] } },
  } };
  const overrides = {
    namespace: "custom", key_1: "title", label_1: "Selected",
    key_2: "available", label_2: "Availability", false_text: "Unavailable",
    key_3: "date", label_3: "Date", date_format: "%Y-%m-%d",
    key_4: "link", label_4: "Guide", link_text: "Read guide", new_tab: true,
    key_5: "other.tags", label_5: "Tags", list_style: "inline",
  };
  for (const [source, override] of [["product", "source_product"], ["collection", "source_collection"]]) {
    const html = await renderBlock("vsn-specifications", {
      ...overrides, source, [override]: resource,
    }, { product, collection: product });
    const labels = [...html.matchAll(/<dt>([^<]*)<\/dt>/g)].map((m) => m[1]);
    assert.deepEqual(labels, ["Selected", "Availability", "Date", "Guide", "Tags"]);
    assert.match(html, /<dd>Selected resource<\/dd>/);
    assert.match(html, /<dd>Unavailable<\/dd>/);
    assert.match(html, /<dd>2026-12-06<\/dd>/);
    assert.match(html, /href="\/en\/pages\/guide"/);
    assert.match(html, /Read guide/);
    assert.match(html, /rel="noopener noreferrer"/);
    assert.match(html, /vsn-value-list--inline/);
    assert.match(html, /<li>First<\/li><li>&lt;Second&gt;<\/li>/);
    assert.doesNotMatch(html, /Wrong product|<Second>/);
  }
});

test("META-006 malformed trailing-dot identities do not resolve single-field values", async () => {
  const product = { id: 1, metafields: { custom: {
    material: { type: "single_line_text_field", value: "Not a valid selection" },
  } } };
  for (const field_key of ["material.", "custom.material.", ".material"]) {
    const output = await renderBlock("vsn-single-field", {
      source: "product", namespace: "custom", field_key, fallback: "Unavailable",
    }, { product });
    assert.doesNotMatch(output, /Not a valid selection/);
    assert.match(output, /Unavailable/);
  }
});

test("META-006 every range and color setting is wired to its own CSS variable at both boundaries", async () => {
  const cssVariables = {
    width: "width", padding: "padding", mobile_padding: "mobile-padding",
    margin_top: "top", margin_bottom: "bottom", gap: "gap",
    font_size: "size", mobile_size: "mobile-size", label_size: "label-size",
    border_width: "border-width", radius: "radius", image_width: "image-width",
    background: "background", text_color: "color", label_color: "label-color", border_color: "border",
  };
  const fields = schema("vsn-specifications").settings.filter((field) =>
    ["range", "color"].includes(field.type));
  assert.deepEqual(new Set(fields.map((field) => field.id)), new Set(Object.keys(cssVariables)));
  const product = { id: 1, metafields: { custom: { title: { type: "single_line_text_field", value: "Title" } } } };
  for (const boundary of ["min", "max"]) {
    const overrides = Object.fromEntries(fields.map((field, index) => [
      field.id, field.type === "range" ? field[boundary] : "#" + (boundary === "min" ? "12" : "ab") + String(index).padStart(4, "0"),
    ]));
    const html = await renderBlock("vsn-specifications", {
      source: "product", namespace: "custom", key_1: "title", ...overrides,
    }, { product });
    for (const field of fields) {
      const expected = overrides[field.id] + (field.type === "range" ? "px" : "");
      assert.ok(html.includes("--vsn-" + cssVariables[field.id] + ": " + expected + ";"), field.id);
    }
  }
});

test("META-006 two independent specifications instances retain all 45 configured settings through serialized fixture roundtrip", async () => {
  const scalar = (type, value) => ({ type, value });
  const first = { id: 91, metafields: { custom: {
    title: scalar("single_line_text_field", "Cotton"),
    flag: scalar("boolean", true),
    date: scalar("date", "2026-12-08"),
    url: scalar("url", "/pages/care"),
    items: scalar("list.single_line_text_field", ["A", "B"]),
  } } };
  const second = { id: 92, metafields: { custom: {
    title: scalar("single_line_text_field", "Wool"),
    flag: scalar("boolean", false),
    date: scalar("date", "2026-12-08"),
    url: scalar("url", "/pages/wool"),
    items: scalar("list.single_line_text_field", ["C", "D"]),
  } } };
  const configured = (owner, source, overrides) => ({
    ...Object.fromEntries(schema("vsn-specifications").settings.filter((s) => s.id).map((s) => [
      s.id, s.type === "product" || s.type === "collection" ? owner : s.default ?? "",
    ])),
    source, namespace: "custom", heading: "Details",
    key_1: "title", label_1: "Material", key_2: "flag", label_2: "Available",
    key_3: "date", label_3: "Date", key_4: "url", label_4: "Guide",
    key_5: "items", label_5: "Items", true_text: "In stock", false_text: "Sold out",
    fallback: "Missing", empty_text: "Empty", link_text: "Read care",
    ...overrides,
  });
  const instances = [
    configured(first, "product", { layout: "cards", columns: "3", alignment: "center", label_weight: "400", date_format: "%d/%m/%Y", list_style: "inline", new_tab: true, visibility: "desktop" }),
    configured(second, "collection", { layout: "table", columns: "2", alignment: "right", label_weight: "700", date_format: "%Y-%m-%d", list_style: "plain", new_tab: false, visibility: "mobile" }),
  ];
  const expectedKeys = new Set(schema("vsn-specifications").settings.filter((s) => s.id).map((s) => s.id));
  for (const [index, config] of instances.entries()) {
    assert.deepEqual(new Set(Object.keys(config)), expectedKeys);
    const context = { product: second, collection: first };
    const id = "instance-" + index;
    const html = await renderBlock("vsn-specifications", config, context, [], id);
    const roundtrip = JSON.parse(JSON.stringify(config));
    assert.equal(await renderBlock("vsn-specifications", roundtrip, context, [], id), html);
    assert.match(html, new RegExp('id="vsn-' + id + '"'));
    assert.match(html, new RegExp("vsn-metafield-block--" + config.layout));
    assert.match(html, new RegExp("vsn-visibility--" + config.visibility));
    assert.ok(html.includes("--vsn-align: " + config.alignment + ";"));
    assert.ok(html.includes("--vsn-label-weight: " + config.label_weight + ";"));
    assert.deepEqual([...html.matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1]), ["Material", "Available", "Date", "Guide", "Items"]);
    assert.match(html, index === 0 ? /<dd>Cotton<\/dd>/ : /<dd>Wool<\/dd>/);
    assert.match(html, index === 0 ? /In stock/ : /Sold out/);
    assert.match(html, index === 0 ? /08\/12\/2026/ : /2026-12-08/);
    assert.match(html, index === 0 ? /vsn-value-list--inline/ : /vsn-value-list--plain/);
    assert.equal(html.includes('target="_blank"'), config.new_tab);
    assert.doesNotMatch(html, index === 0 ? /Wool|Sold out/ : /Cotton|In stock/);
  }
  const empty = await renderBlock("vsn-specifications", { ...instances[0], key_5: "missing", hide_empty: false }, { product: first });
  assert.match(empty, /<dt>Items<\/dt><dd>Empty<\/dd>/);
  const hidden = await renderBlock("vsn-specifications", { ...instances[0], key_5: "missing", hide_empty: true }, { product: first });
  assert.doesNotMatch(hidden, /<dt>Items<\/dt>/);
});

test("META-006 all explicit and auto source selections resolve only their intended resource", async () => {
  const resource = (name) => ({ id: name, metafields: { custom: { title: { type: "single_line_text_field", value: name } } } });
  const product = { ...resource("Product"), selected_or_first_available_variant: resource("Variant") };
  const context = { product, collection: resource("Collection"), shop: resource("Shop"), page: resource("Page"), article: resource("Article"), blog: resource("Blog") };
  for (const [source, label] of Object.entries({ product: "Product", variant: "Variant", collection: "Collection", shop: "Shop", page: "Page", article: "Article", blog: "Blog" })) {
    const overrides = { source, namespace: "custom", key_1: "title" };
    const output = await renderBlock("vsn-specifications", overrides, context);
    assert.ok(output.includes("<dd>" + label + "</dd>"), source);
    if (source !== "variant") {
      const auto = await renderBlock("vsn-specifications", { ...overrides, source: "auto" }, {
        ...context, request: { page_type: source === "shop" ? "index" : source, design_mode: false },
      });
      assert.ok(auto.includes("<dd>" + label + "</dd>"), "auto " + source);
    }
  }
});

test("META-006 three-column cards collapse to two columns inside mid-width sections", () => {
  const css = readFileSync(root + "/assets/vsn-metafields.css", "utf8");
  assert.match(css, /@container \(max-width: 800px\)\s*\{[\s\S]*?\.vsn-metafield-block--cards\[data-vsn-columns="3"\] \.vsn-metafield-block__rows\s*\{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
});

test("META-006 all five app blocks use one isolated runtime and field identity resolver with unchanged schema contracts", async () => {
  const runtime = readFileSync(root + "/snippets/vsn-block-runtime.liquid", "utf8");
  const resolver = readFileSync(root + "/snippets/vsn-resolve-field.liquid", "utf8");
  assert.match(runtime, /assign product_owner = block.settings.source_product/);
  assert.match(runtime, /product_owner.id != blank and product.id != blank/);
  assert.match(resolver, /owner.metafields\[field_namespace\]\[field_key\]/);
  assert.match(resolver, /render_kind == 'specification-row'/);
  for (const name of blocks) {
    const blockSource = readFileSync(root + "/blocks/" + name + ".liquid", "utf8");
    const markup = blockSource.split("{% schema %}")[0];
    assert.match(markup, /render 'vsn-block-runtime'/);
    assert.doesNotMatch(markup, /assign product_owner|owner.metafields/);
    const missing = await renderBlock(name, { source: "variant" }, { request: { page_type: "product", design_mode: true } });
    assert.match(missing, /data-vsn-track="false"/, name + " must not track a missing product");
    const emptyId = await renderBlock(name, { source: "variant" }, {
      product: { id: "", selected_or_first_available_variant: { id: 2 } },
      request: { page_type: "product", design_mode: true },
    });
    assert.match(emptyId, /data-vsn-track="false"/);
  }
});

test("META-006 shared identity resolver isolates mixed namespaces, blank keys, and row-specific fallback", async () => {
  const product = { id: 201, metafields: {
    custom: { zero: { type: "number_integer", value: 0 }, flag: { type: "boolean", value: false } },
    other: { label: { type: "single_line_text_field", value: "Other namespace" } },
  } };
  const html = await renderBlock("vsn-specifications", {
    source: "product", namespace: "custom", key_1: " zero ", label_1: "Count",
    key_2: "custom . flag", label_2: "Available", false_text: "No",
    key_3: "other.label", label_3: "Mixed", key_4: "custom.", key_5: "missing",
    hide_empty: false, empty_text: "Unavailable",
  }, { product });
  assert.match(html, /<dt>Count<\/dt><dd>0<\/dd>/);
  assert.match(html, /<dt>Available<\/dt><dd>No<\/dd>/);
  assert.match(html, /<dt>Mixed<\/dt><dd>Other namespace<\/dd>/);
  assert.match(html, /<dt>missing<\/dt><dd>Unavailable<\/dd>/);
  assert.equal((html.match(/class="vsn-metafield-block__row"/g) || []).length, 4);
});
