export const HELP_SCREENSHOTS = {
  "fields": [
    {
      "src": "/help/screenshots/definition-form-v1-2-3-1791058322833.jpg",
      "title": "Create a custom definition",
      "alt": "Actual app form with Name, Namespace, Key, Type, Description and access options",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:12:02.833000+00:00",
      "version": "1.2.3",
      "steps": [
        "Open Fields & values → Custom definitions.",
        "Start with Name; check Namespace and the generated Key. Change Key if needed.",
        "Choose Type, enter Description, then scroll to Value validation before saving."
      ]
    },
    {
      "src": "/help/screenshots/type-picker-v1-2-3-1791058301694.jpg",
      "title": "Choose One or List",
      "alt": "Actual open type picker with searchable grouped options and type icons",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:11:41.694000+00:00",
      "version": "1.2.3",
      "steps": [
        "Select Type to open the picker.",
        "Type a format such as single line in Search type.",
        "One saves one value; List saves several. Escape closes the picker."
      ]
    },
    {
      "src": "/help/screenshots/resource-picker-v1-2-3-1791058440430.jpg",
      "title": "Choose the resource that owns the field",
      "alt": "Actual searchable Metafield resource picker filtered to Product and Product variant",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:14:00.430000+00:00",
      "version": "1.2.3",
      "steps": [
        "Select Metafield resource above the definition form.",
        "Type product to narrow the loaded choices.",
        "Product stores shared details; Product variant stores details for one variant."
      ]
    }
  ],
  "values": [
    {
      "src": "/help/screenshots/value-reload-v1-2-4-20261014.jpg",
      "title": "Reload saved content after an error",
      "alt": "Actual Staging File QA editor with Reload value and the saved media reference restored after a rejected Page ID",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-14",
      "version": "1.2.4",
      "steps": [
        "Keep the intended Resource and Definition selected.",
        "Select Reload value to discard the unsaved draft and read Shopify's saved content again. The button is disabled during a value read or save.",
        "Check the restored value before editing again. This staging example preserved its saved media reference and cleared the rejected input's error."
      ]
    },
    {
      "src": "/help/screenshots/values-v1-2-3-1791059463680.jpg",
      "title": "Select an item and its field",
      "alt": "Actual Resource values panel with a selected product, selected text definition, empty value and disabled save",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:31:03.680000+00:00",
      "version": "1.2.3",
      "steps": [
        "Use Search resources to fetch items, then choose the exact Resource. This captured version labels it Search resource title.",
        "Choose Definition; its type determines the Value input.",
        "This example is empty. Enter a valid value before Save value becomes available."
      ]
    },
    {
      "src": "/help/screenshots/value-invalid-v1-2-3-1791062888189.jpg",
      "title": "Fix text that breaks a saved rule",
      "alt": "Actual Care QA text editor showing minimum 3, maximum 120 and the rejected two-character value ab",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T21:28:08.189000+00:00",
      "version": "1.2.3",
      "steps": [
        "Choose Resource and Definition in Fields & values.",
        "Read Value validation above the input. This example needs 3–120 characters.",
        "The error explains why ab cannot save. Correct the text, then select Save value."
      ]
    },
    {
      "src": "/help/screenshots/value-readback-v1-2-3-1791063169545.jpg",
      "title": "Reopen a saved value",
      "alt": "Actual private staging QA product with the imported quoted text loaded again in its Care QA field",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T21:32:49.545000+00:00",
      "version": "1.2.3",
      "steps": [
        "Return to Fields & values after saving or importing.",
        "Choose the same Resource and Definition again.",
        "Read the loaded Value. The quoted QA text in this example survived import and reopening."
      ]
    }
  ],
  "metaobjects": [
    {
      "src": "/help/screenshots/metaobjects-v1-2-3-1791058650647.jpg",
      "title": "Choose a reusable content definition",
      "alt": "Actual metaobject definition metadata and a private draft QA entry",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:17:30.647000+00:00",
      "version": "1.2.3",
      "steps": [
        "Open Metaobjects and choose the definition.",
        "Check Name, Description and Storefront access before Save metadata.",
        "Use the entries below to read or edit one content record."
      ]
    },
    {
      "src": "/help/screenshots/metaobject-validation-v1-2-3-1791058563743.jpg",
      "title": "Read a validation error before retrying",
      "alt": "Actual private draft metaobject form rejecting text below the saved minimum length",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:16:03.743000+00:00",
      "version": "1.2.3",
      "steps": [
        "The example definition requires at least 3 characters.",
        "Saving ab shows Text violates min length 3.",
        "Enter text that meets the rule and save again. The invalid attempt does not create an entry."
      ]
    }
  ],
  "imports": [
    {
      "src": "/help/screenshots/imports-v1-2-3-1791058693478.jpg",
      "title": "Choose a file or paste CSV content",
      "alt": "Actual CSV input panel with template download, file chooser and paste content",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:18:13.478000+00:00",
      "version": "1.2.3",
      "steps": [
        "Download CSV template and preserve its header.",
        "Choose your CSV file or paste the same content into CSV content.",
        "Select Validate and preview; inspect the rows before applying."
      ]
    },
    {
      "src": "/help/screenshots/csv-preview-v1-2-3-1791058894515.jpg",
      "title": "Inspect proposed values and invalid rows",
      "alt": "Actual saved CSV preview with two invalid rows, zero processed and disabled apply",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:21:34.515000+00:00",
      "version": "1.2.3",
      "steps": [
        "Compare Before → proposed and read Result for every row.",
        "Quoted commas and quotes are shown as the intended text.",
        "All rows in this example are invalid, so Apply / resume next chunk is disabled. Fix the input and make a new preview."
      ]
    },
    {
      "src": "/help/screenshots/import-result-v1-2-3-1791063080131.jpg",
      "title": "Read saved and invalid results",
      "alt": "Actual completed two-row staging import showing one saved care value and one invalid missing definition",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T21:31:20.131000+00:00",
      "version": "1.2.3",
      "steps": [
        "Check each Before → proposed value before confirming Apply only valid rows.",
        "Select Apply / resume next chunk. Valid rows can save while invalid rows are skipped.",
        "Reload Import & export, choose the completed job and read Result for each row. This example processed 2/2 with one saved and one invalid."
      ]
    },
    {
      "src": "/help/screenshots/import-conflict-v1-2-3-1791063345004.jpg",
      "title": "Protect an edit made after preview",
      "alt": "Actual staging import result showing a conflict and no write after the same private product field changed in native Shopify",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T21:35:45.004000+00:00",
      "version": "1.2.3",
      "steps": [
        "A preview records the value that existed when you reviewed it.",
        "If someone changes that field before Apply, the old preview becomes a conflict.",
        "Read Value changed after preview; no write was made. Check the newer value and create a new preview if another update is still needed."
      ]
    }
  ],
  "storefront": [
    {
      "src": "/help/screenshots/theme-saved-v1-2-3-1791059530365.jpg",
      "title": "Find saved app blocks in a draft theme",
      "alt": "Actual Shopify Horizon draft editor with app blocks retained after save and reload",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:32:10.365000+00:00",
      "version": "1.2.3",
      "steps": [
        "In Shopify Admin open Online Store → Themes → Edit theme for your draft.",
        "In a compatible section choose Add block → Apps → a VSN block.",
        "Select its row to open settings on the left. Save updates this draft; Publish is a separate action."
      ]
    }
  ],
  "plans": [
    {
      "src": "/help/screenshots/plans-v1-2-4-20261021.jpg",
      "title": "Compare all eight plans before choosing",
      "alt": "Plans page with eight plan cards from Lite $10 to Unlimited $250, Growth marked as the current test plan, and the start of the full comparison table",
      "width": 1280,
      "height": 1160,
      "capturedAt": "2026-10-21T13:30:00+00:00",
      "version": "1.2.4",
      "caption": "Rendered from app source",
      "steps": [
        "Open Plans to compare rows per import, list items, metaobject fields and Premium features across all eight plans.",
        "The highlighted card and table column are your current plan after Shopify status verification.",
        "Switching requires Shopify approval; your current plan stays active until Shopify confirms the change."
      ]
    }
  ],
  "recovery": [
    {
      "src": "/help/screenshots/connection-v1-2-3-1791059723687.jpg",
      "title": "Read connection and permission status",
      "alt": "Actual staging connection panel showing reachable database, active subscription and ready reference tools",
      "width": 1363,
      "height": 936,
      "capturedAt": "2026-10-03T20:35:23.687000+00:00",
      "version": "1.2.3",
      "steps": [
        "Open Help center → Connection & permissions.",
        "Select Refresh status to retrieve current readiness.",
        "Ready means this tool has its required permission; it does not certify every possible action. Saved imports counts preview jobs too."
      ]
    }
  ]
};

export const WORKSPACE_SCREENSHOTS = [
  {
    "src": "/help/screenshots/workspace-v1-2-3-1791058207145.jpg",
    "title": "Recognize the app workspace",
    "alt": "Actual staging app header, version tag and expanded workspace menu",
    "width": 1123,
    "height": 823,
    "capturedAt": "2026-10-03T20:10:07.145000+00:00",
    "version": "1.2.3",
    "steps": [
      "The app name and version sit in the top header.",
      "Use the left menu for Fields & values, Metaobjects, Import & export, Plans or Help center."
    ]
  },
  {
    "src": "/help/screenshots/collapsed-menu-v1-2-3-1791058397661.jpg",
    "title": "Use an icon-only menu",
    "alt": "Actual collapsed workspace menu with a focused Fields & values tooltip",
    "width": 1363,
    "height": 936,
    "capturedAt": "2026-10-03T20:13:17.661000+00:00",
    "version": "1.2.3",
    "steps": [
      "Select Collapse menu to save space or Expand navigation to restore labels.",
      "Focus an icon with Tab or hover to see its name. Escape dismisses the tooltip."
    ]
  },
  {
    "src": "/help/screenshots/help-v1-2-3-1791059376238.jpg",
    "title": "Start with one complete example",
    "alt": "Actual Help center with the care instructions beginner example",
    "width": 1363,
    "height": 936,
    "capturedAt": "2026-10-03T20:29:36.238000+00:00",
    "version": "1.2.3",
    "steps": [
      "Open Help center to follow the care instructions example one step at a time.",
      "Use the topic links or search guides to find the option you need."
    ]
  }
];

export const THEME_SCREENSHOTS = {
  "vsn-single-field": {
    "src": "/help/screenshots/theme-single-field-v1-2-3-1791059307457.jpg",
    "title": "Single field in Shopify’s theme editor",
    "alt": "Actual Single field block with source controls in the left settings panel",
    "width": 1363,
    "height": 936,
    "capturedAt": "2026-10-03T20:28:27.457000+00:00",
    "version": "1.2.3",
    "steps": [
      "Start with Resource, optional overrides, Default namespace and Metafield key.",
      "Use the exact namespace and key of saved, storefront-readable content.",
      "Scroll the left settings panel for presentation and format controls explained below. The screenshot shows the visible source controls, not every setting at once."
    ]
  },
  "vsn-specifications": {
    "src": "/help/screenshots/theme-specifications-v1-2-3-1791059359237.jpg",
    "title": "Specifications in Shopify’s theme editor",
    "alt": "Actual Specifications block with source controls in the left settings panel",
    "width": 1363,
    "height": 936,
    "capturedAt": "2026-10-03T20:29:19.237000+00:00",
    "version": "1.2.3",
    "steps": [
      "Start with Resource, optional overrides, Default namespace and Metafield key.",
      "Use the exact namespace and key of saved, storefront-readable content.",
      "Scroll the left settings panel for presentation and format controls explained below. The screenshot shows the visible source controls, not every setting at once."
    ]
  },
  "vsn-faq": {
    "src": "/help/screenshots/theme-faq-v1-2-3-1791059386729.jpg",
    "title": "FAQ in Shopify’s theme editor",
    "alt": "Actual FAQ block with source controls in the left settings panel",
    "width": 1363,
    "height": 936,
    "capturedAt": "2026-10-03T20:29:46.729000+00:00",
    "version": "1.2.3",
    "steps": [
      "Start with Resource, optional overrides, Default namespace and Metafield key.",
      "Use the exact namespace and key of saved, storefront-readable content.",
      "Scroll the left settings panel for presentation and format controls explained below. The screenshot shows the visible source controls, not every setting at once."
    ]
  },
  "vsn-reference-cards": {
    "src": "/help/screenshots/theme-reference-cards-v1-2-3-1791059432776.jpg",
    "title": "Reference cards in Shopify’s theme editor",
    "alt": "Actual Reference cards block with source controls in the left settings panel",
    "width": 1363,
    "height": 936,
    "capturedAt": "2026-10-03T20:30:32.776000+00:00",
    "version": "1.2.3",
    "steps": [
      "Start with Resource, optional overrides, Default namespace and Metafield key.",
      "Use the exact namespace and key of saved, storefront-readable content.",
      "Scroll the left settings panel for presentation and format controls explained below. The screenshot shows the visible source controls, not every setting at once."
    ]
  },
  "vsn-media": {
    "src": "/help/screenshots/theme-media-v1-2-3-1791059463202.jpg",
    "title": "Media in Shopify’s theme editor",
    "alt": "Actual Media block with source controls in the left settings panel",
    "width": 1363,
    "height": 936,
    "capturedAt": "2026-10-03T20:31:03.202000+00:00",
    "version": "1.2.3",
    "steps": [
      "Start with Resource, optional overrides, Default namespace and Metafield key.",
      "Use the exact namespace and key of saved, storefront-readable content.",
      "Scroll the left settings panel for presentation and format controls explained below. The screenshot shows the visible source controls, not every setting at once."
    ]
  }
};
