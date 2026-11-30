use std::time::Instant;

use lopdf::{Dictionary, Document, Object, Stream};
use pdf_engine::*;

/// Builds an n-page Letter PDF whose MediaBox and Resources are inherited from `/Pages`,
/// with each page showing the text `(P<n>)`.
fn fixture(pages: u32) -> Vec<u8> {
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();

    let mut font = Dictionary::new();
    font.set("Type", Object::Name(b"Font".to_vec()));
    font.set("Subtype", Object::Name(b"Type1".to_vec()));
    font.set("BaseFont", Object::Name(b"Helvetica".to_vec()));
    let font_id = doc.add_object(font);
    let mut fonts = Dictionary::new();
    fonts.set("F1", Object::Reference(font_id));
    let mut resources = Dictionary::new();
    resources.set("Font", Object::Dictionary(fonts));
    let resources_id = doc.add_object(resources);

    let mut kids = Vec::new();
    for i in 1..=pages {
        let content = format!("BT /F1 24 Tf 72 700 Td (P{i}) Tj ET").into_bytes();
        let content_id = doc.add_object(Stream::new(Dictionary::new(), content));
        let mut page = Dictionary::new();
        page.set("Type", Object::Name(b"Page".to_vec()));
        page.set("Parent", Object::Reference(pages_id));
        page.set("Contents", Object::Reference(content_id));
        kids.push(Object::Reference(doc.add_object(page)));
    }

    let mut pages_dict = Dictionary::new();
    pages_dict.set("Type", Object::Name(b"Pages".to_vec()));
    pages_dict.set("Kids", Object::Array(kids));
    pages_dict.set("Count", Object::Integer(pages as i64));
    pages_dict.set("Resources", Object::Reference(resources_id));
    pages_dict.set(
        "MediaBox",
        Object::Array(vec![Object::Integer(0), Object::Integer(0), Object::Integer(612), Object::Integer(792)]),
    );
    doc.objects.insert(pages_id, Object::Dictionary(pages_dict));

    let mut catalog = Dictionary::new();
    catalog.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog.set("Pages", Object::Reference(pages_id));
    let catalog_id = doc.add_object(catalog);
    doc.trailer.set("Root", Object::Reference(catalog_id));

    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn tiny_png() -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, 2, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_image_data(&[255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255])
            .unwrap();
    }
    out
}

fn highlight(page: u32) -> DrawPrimitive {
    DrawPrimitive::Rect(RectPrimitive {
        page,
        x: 72.0,
        y: 690.0,
        width: 120.0,
        height: 30.0,
        fill_rgba: Some([1.0, 0.9, 0.0, 0.35]),
        stroke_rgba: None,
        stroke_width: 0.0,
        blend_mode: BlendMode::Multiply,
    })
}

fn ink(page: u32) -> DrawPrimitive {
    DrawPrimitive::Path(PathPrimitive {
        page,
        points: vec![(100.0, 100.0), (150.0, 140.0), (200.0, 110.0)],
        stroke_rgba: [0.0, 0.0, 1.0, 1.0],
        stroke_width: 2.0,
        line_cap: LineCap::Round,
        line_join: LineJoin::Round,
        closed: false,
    })
}

fn text(page: u32, s: &str) -> DrawPrimitive {
    DrawPrimitive::Text(TextPrimitive {
        page,
        x: 72.0,
        y: 600.0,
        width: 200.0,
        text: s.into(),
        font_family: StandardFont::Helvetica,
        font_size: 12.0,
        color_rgb: [0.0, 0.0, 0.0],
        line_height: 1.2,
        letter_spacing: 0.0,
        bold: false,
        italic: false,
        rotation: 0.0,
        opacity: 1.0,
    })
}

fn image(page: u32) -> DrawPrimitive {
    DrawPrimitive::Image(ImagePrimitive {
        page,
        x: 300.0,
        y: 100.0,
        width: 120.0,
        height: 60.0,
        data: tiny_png(),
        format: ImageFormat::Png,
    })
}

fn run(input: &[u8], primitives: &[DrawPrimitive], page_ops: &[PageOp]) -> Result<ExportOutput> {
    export(
        input,
        &ExportRequest {
            primitives,
            page_ops,
            mode: ExportMode::Flatten,
        },
    )
}

fn page_text(doc: &Document, position: u32) -> String {
    let id = doc.get_pages()[&position];
    String::from_utf8_lossy(&doc.get_page_content(id).unwrap()).into_owned()
}

#[test]
fn flattens_every_primitive_kind() {
    let input = fixture(2);
    let prims = [highlight(1), ink(1), text(1, "Hello world"), image(1)];
    let out = run(&input, &prims, &[]).unwrap();
    assert!(out.warnings.is_empty());

    let doc = Document::load_mem(&out.bytes).unwrap();
    let content = page_text(&doc, 1);
    assert!(content.starts_with("q\n"), "original content must be isolated");
    assert!(content.contains("(P1)"));
    assert!(content.contains("/PRXgs0 gs"));
    assert!(content.contains("72 690 120 30 re"));
    assert!(content.contains("100 100 m"));
    assert!(content.contains("/PRXf0 12 Tf"));
    assert!(content.contains("/PRXim0 Do"));

    let page_id = doc.get_pages()[&1];
    let resources = doc
        .get_dictionary(page_id)
        .unwrap()
        .get(b"Resources")
        .unwrap()
        .as_dict()
        .unwrap();
    // Original inherited font is still reachable, plus our additions.
    let fonts = resources.get(b"Font").unwrap().as_dict().unwrap();
    assert!(fonts.has(b"F1") && fonts.has(b"PRXf0"));
    let gs_id = resources
        .get(b"ExtGState")
        .unwrap()
        .as_dict()
        .unwrap()
        .get(b"PRXgs0")
        .unwrap()
        .as_reference()
        .unwrap();
    let gs = doc.get_dictionary(gs_id).unwrap();
    assert_eq!(gs.get(b"BM").unwrap().as_name().unwrap(), b"Multiply");

    let im_id = resources
        .get(b"XObject")
        .unwrap()
        .as_dict()
        .unwrap()
        .get(b"PRXim0")
        .unwrap()
        .as_reference()
        .unwrap();
    let im = doc.get_object(im_id).unwrap().as_stream().unwrap();
    assert!(im.dict.has(b"SMask"), "PNG alpha must become a soft mask");

    // Page 2 was untouched and does not see page 1's resources.
    assert!(!page_text(&doc, 2).contains("PRX"));
}

#[test]
fn page_ops_apply_after_drawing_and_annotations_follow_their_page() {
    let input = fixture(3);
    let prims = [highlight(3)];
    let ops = [
        PageOp::Rotate { page: 2, degrees: 90 },
        PageOp::Delete { page: 1 },
        PageOp::Reorder { from: 2, to: 1 }, // [2,3] -> [3,2]
    ];
    let out = run(&input, &prims, &ops).unwrap();
    assert_eq!(out.page_count, 2);

    let doc = Document::load_mem(&out.bytes).unwrap();
    let first = page_text(&doc, 1);
    assert!(first.contains("(P3)") && first.contains(" re\n"));
    assert!(page_text(&doc, 2).contains("(P2)"));

    let second_id = doc.get_pages()[&2];
    let page = doc.get_dictionary(second_id).unwrap();
    assert_eq!(page.get(b"Rotate").unwrap().as_i64().unwrap(), 90);
    assert!(page.has(b"MediaBox"), "inherited MediaBox must be materialized");
}

#[test]
fn rotation_normalizes() {
    let input = fixture(1);
    let ops = [
        PageOp::Rotate { page: 1, degrees: -90 },
        PageOp::Rotate { page: 1, degrees: 180 },
    ];
    let out = run(&input, &[], &ops).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();
    let id = doc.get_pages()[&1];
    let rotate = doc.get_dictionary(id).unwrap().get(b"Rotate").unwrap().as_i64().unwrap();
    assert_eq!(rotate, 90);
}

#[test]
fn rejects_invalid_input() {
    let input = fixture(2);
    let err = run(&input, &[highlight(9)], &[]).unwrap_err();
    assert!(matches!(err, EngineError::InvalidPrimitive { index: 0, .. }));

    let err = run(&input, &[], &[PageOp::Rotate { page: 1, degrees: 45 }]).unwrap_err();
    assert!(matches!(err, EngineError::InvalidPageOp { index: 0, .. }));

    let ops = [PageOp::Delete { page: 1 }, PageOp::Delete { page: 2 }];
    let err = run(&input, &[], &ops).unwrap_err();
    assert!(matches!(err, EngineError::InvalidPageOp { index: 1, .. }));

    let err = run(b"not a pdf", &[], &[]).unwrap_err();
    assert_eq!(err.code(), "PDF_PARSE");
}

#[test]
fn replaces_unsupported_characters_with_warning() {
    let input = fixture(1);
    let out = run(&input, &[text(1, "Selamat datang 中文")], &[]).unwrap();
    assert_eq!(out.warnings.len(), 1);
    assert!(out.warnings[0].contains('中'));
}

#[test]
fn letter_spacing_sets_character_spacing() {
    let input = fixture(1);
    let mut spaced = text(1, "900101145678");
    if let DrawPrimitive::Text(t) = &mut spaced {
        t.font_family = StandardFont::Courier;
        t.letter_spacing = 6.5;
    }
    let out = run(&input, &[spaced], &[]).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();
    let content = page_text(&doc, 1);
    assert!(content.contains("6.5 Tc"));
    // 12 chars x (7.2 + 6.5) = 164.4pt fits the 200pt box: still one line.
    assert!(!content.contains("T*"));

    let unspaced = run(&input, &[text(1, "Hello")], &[]).unwrap();
    assert!(!page_text(&Document::load_mem(&unspaced.bytes).unwrap(), 1).contains(" Tc"));
}

#[test]
fn bold_and_italic_use_their_own_base_fonts() {
    let input = fixture(1);
    let styled = |bold: bool, italic: bool| {
        let mut p = text(1, "Hello");
        if let DrawPrimitive::Text(t) = &mut p {
            t.bold = bold;
            t.italic = italic;
        }
        p
    };
    let prims = [styled(false, false), styled(true, false), styled(true, true), styled(true, false)];
    let out = run(&input, &prims, &[]).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();

    let mut base_fonts: Vec<String> = doc
        .objects
        .values()
        .filter_map(|o| o.as_dict().ok())
        .filter(|d| d.get(b"Type").and_then(|t| t.as_name()).ok() == Some(b"Font".as_slice()))
        .filter_map(|d| d.get(b"BaseFont").and_then(|n| n.as_name()).ok())
        .map(|n| String::from_utf8_lossy(n).into_owned())
        .collect();
    base_fonts.sort();
    // The fixture's own Helvetica, then one resource per style, shared by both bold texts.
    assert_eq!(base_fonts, ["Helvetica", "Helvetica", "Helvetica-Bold", "Helvetica-BoldOblique"]);
    let content = page_text(&doc, 1);
    assert!(content.contains("/PRXf0 12 Tf") && content.contains("/PRXf1 12 Tf") && content.contains("/PRXf2 12 Tf"));
}

#[test]
fn rotated_transparent_text_uses_cm_and_gs() {
    let input = fixture(1);
    let mut t = text(1, "FOR BANK USE ONLY");
    if let DrawPrimitive::Text(p) = &mut t { p.rotation = 90.0; p.opacity = 0.25; }
    let out = run(&input, &[t], &[]).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();
    let c = page_text(&doc, 1);
    assert!(c.contains("0 1 -1 0 72 600 cm"));
    assert!(c.contains(" gs"));
    assert!(c.contains("1 0 0 1 0 -8.616 Tm"));
}

#[test]
fn default_rotation_and_opacity_are_byte_identical() {
    let input = fixture(1);
    let out = run(&input, &[text(1, "Hello")], &[]).unwrap();
    let c = page_text(&Document::load_mem(&out.bytes).unwrap(), 1);
    assert!(!c.contains(" cm") && !c.contains(" gs"));
    assert!(c.contains("1 0 0 1 72 591.384 Tm"));
}

#[test]
fn path_line_join_defaults_to_round_and_follows_the_primitive() {
    let input = fixture(1);
    // A path with no lineJoin on the wire keeps today's `1 j`.
    let json = r#"[{"kind":"path","page":1,"points":[[1,2],[3,4]],"strokeRgba":[0,0,0,1],"strokeWidth":2}]"#;
    let prims: Vec<DrawPrimitive> = serde_json::from_str(json).unwrap();
    let c = page_text(&Document::load_mem(&run(&input, &prims, &[]).unwrap().bytes).unwrap(), 1);
    assert!(c.lines().any(|l| l.trim() == "1 j"), "default join: {c}");

    for (name, op) in [("miter", "0 j"), ("round", "1 j"), ("bevel", "2 j")] {
        let json = format!(
            r#"[{{"kind":"path","page":1,"points":[[1,2],[3,4]],"strokeRgba":[0,0,0,1],"strokeWidth":2,"lineJoin":"{name}"}}]"#
        );
        let prims: Vec<DrawPrimitive> = serde_json::from_str(&json).unwrap();
        let c = page_text(&Document::load_mem(&run(&input, &prims, &[]).unwrap().bytes).unwrap(), 1);
        assert!(c.lines().any(|l| l.trim() == op), "{name} join: {c}");
    }
    let bad = r#"[{"kind":"path","page":1,"points":[[1,2]],"strokeRgba":[0,0,0,1],"strokeWidth":2,"lineJoin":"pointy"}]"#;
    assert!(serde_json::from_str::<Vec<DrawPrimitive>>(bad).is_err());
}

#[test]
fn rejects_bad_rotation_and_opacity() {
    let input = fixture(1);
    for (rot, op) in [(f64::NAN, 1.0), (400.0, 1.0), (0.0, 1.5), (0.0, -0.1)] {
        let mut t = text(1, "x");
        if let DrawPrimitive::Text(p) = &mut t { p.rotation = rot; p.opacity = op; }
        assert!(run(&input, &[t], &[]).is_err());
    }
}

#[test]
fn deserializes_frontend_wire_format() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let json = format!(
        r#"[
        {{"kind":"rect","page":1,"x":1,"y":2,"width":3,"height":4,"fillRgba":[1,1,0,0.35],"blendMode":"multiply"}},
        {{"kind":"path","page":1,"points":[[1,2],[3,4]],"strokeRgba":[0,0,0,1],"strokeWidth":2,"lineCap":"round"}},
        {{"kind":"text","page":1,"x":1,"y":2,"width":100,"text":"Hi","fontFamily":"helvetica","fontSize":12,"colorRgb":[0,0,0],"lineHeight":1.2,"letterSpacing":2.5}},
        {{"kind":"text","page":1,"x":1,"y":2,"width":100,"text":"Hi","fontSize":12,"colorRgb":[0,0,0],"rotation":30,"opacity":0.5}},
        {{"kind":"image","page":1,"x":1,"y":2,"width":3,"height":4,"dataBase64":"{}","format":"png"}}
    ]"#,
        STANDARD.encode(tiny_png())
    );
    let prims: Vec<DrawPrimitive> = serde_json::from_str(&json).unwrap();
    assert_eq!(prims.len(), 5);
    match (&prims[2], &prims[3]) {
        (DrawPrimitive::Text(a), DrawPrimitive::Text(b)) => {
            assert_eq!((a.rotation, a.opacity), (0.0, 1.0));
            assert_eq!((b.rotation, b.opacity), (30.0, 0.5));
        }
        _ => panic!("expected text primitives"),
    }
    let ops: Vec<PageOp> =
        serde_json::from_str(r#"[{"op":"rotate","page":1,"degrees":90},{"op":"reorder","from":1,"to":2}]"#).unwrap();
    assert_eq!(ops[0], PageOp::Rotate { page: 1, degrees: 90 });
}

#[test]
fn exports_watermark_and_stamp_primitives() {
    let json = r#"[
        {"kind":"text","page":1,"x":120,"y":500,"width":1000,"text":"FOR BANK USE ONLY","fontFamily":"helvetica","fontSize":48,"colorRgb":[0.5,0.5,0.5],"lineHeight":1.2,"bold":true,"rotation":54.75,"opacity":0.2},
        {"kind":"text","page":2,"x":200,"y":300,"width":200,"text":"HRMS","fontFamily":"helvetica","fontSize":36,"colorRgb":[0.8,0,0],"lineHeight":1.2,"bold":true,"rotation":-8,"opacity":0.85},
        {"kind":"path","page":2,"points":[[190,340],[330,348],[322,290],[182,282]],"strokeRgba":[0.8,0,0,0.85],"strokeWidth":2.88,"closed":true},
        {"kind":"text","page":2,"x":100,"y":200,"width":200,"text":"HRMS 中","fontFamily":"helvetica","fontSize":12,"colorRgb":[0,0,0],"lineHeight":1.2,"bold":true,"rotation":0,"opacity":0.5}
    ]"#;
    let prims: Vec<DrawPrimitive> = serde_json::from_str(json).unwrap();
    let input = fixture(2);
    let out = run(&input, &prims, &[]).unwrap();
    assert!(out.warnings.iter().any(|w| w.contains('中')), "warnings: {:?}", out.warnings);

    let doc = Document::load_mem(&out.bytes).unwrap();
    let p1 = page_text(&doc, 1);
    assert!(p1.contains(" cm") && p1.contains(" gs"));
    let hex: String = "FOR BANK USE ONLY".bytes().map(|b| format!("{b:02X}")).collect();
    assert!(p1.to_uppercase().contains(&format!("<{hex}>")), "hex text missing: {p1}");

    let p2 = page_text(&doc, 2);
    assert!(p2.lines().any(|l| l.trim() == "s"), "closed stroked path missing: {p2}");

    // The stroke alpha lives in an ExtGState referenced from the page resources.
    let page_id = doc.get_pages()[&2];
    let resources = doc.get_dictionary(page_id).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
    let gs = resources.get(b"ExtGState").unwrap().as_dict().unwrap();
    let has_stroke_alpha = gs.iter().any(|(_, v)| {
        let d = match v {
            Object::Reference(id) => doc.get_dictionary(*id).unwrap(),
            other => other.as_dict().unwrap(),
        };
        d.get(b"CA").ok().and_then(|o| o.as_float().ok()).map_or(false, |f| (f - 0.85).abs() < 1e-4)
    });
    assert!(has_stroke_alpha, "no /CA 0.85 ExtGState in page 2 resources");
}

/// Budget: < 800 ms for 100 pages / 200 annotations. Only enforced in release builds:
/// `cargo test -p pdf-engine --release perf_budget -- --nocapture`
#[test]
fn perf_budget() {
    let input = fixture(100);
    let mut prims = Vec::new();
    for i in 0..200u32 {
        let page = i % 100 + 1;
        prims.push(match i % 4 {
            0 => highlight(page),
            1 => ink(page),
            2 => text(page, "The quick brown fox jumps over the lazy dog, several times over."),
            _ => image(page),
        });
    }
    let started = Instant::now();
    let out = run(&input, &prims, &[PageOp::Rotate { page: 1, degrees: 90 }]).unwrap();
    let elapsed = started.elapsed();
    println!("flattened 100 pages / 200 primitives in {elapsed:?}");
    assert_eq!(out.page_count, 100);
    if !cfg!(debug_assertions) {
        assert!(elapsed.as_millis() < 800, "budget exceeded: {elapsed:?}");
    }
}

/// Real output of pdf.js `saveDocument()` after filling a text field and ticking a checkbox
/// (an incremental update on top of the original), plus the text primitive the app sent.
#[test]
fn exports_pdfjs_filled_form_with_added_text() {
    let input = include_bytes!("fixtures/filled-form.pdf");
    let prims: Vec<DrawPrimitive> = serde_json::from_str(
        r#"[{"kind":"text","page":2,"x":124.99999999999997,"y":661.6,"width":200,"text":"Jane Tester",
             "fontFamily":"helvetica","fontSize":11,"colorRgb":[0,0,0],"lineHeight":1.2}]"#,
    )
    .unwrap();
    let out = run(input, &prims, &[]).unwrap();
    assert!(out.warnings.is_empty());

    let doc = Document::load_mem(&out.bytes).unwrap();
    // Field values from the incremental update survive the rewrite.
    let acroform = doc.catalog().unwrap().get(b"AcroForm").unwrap().as_reference().unwrap();
    let fields = doc.get_dictionary(acroform).unwrap().get(b"Fields").unwrap().as_array().unwrap().clone();
    let name = doc.get_dictionary(fields[0].as_reference().unwrap()).unwrap();
    assert_eq!(name.get(b"V").unwrap().as_str().unwrap(), b"Jane Tester");
    assert!(name.has(b"AP"), "pdf.js appearance stream must be kept so other viewers show the value");
    let agree = doc.get_dictionary(fields[1].as_reference().unwrap()).unwrap();
    assert_eq!(agree.get(b"V").unwrap().as_name().unwrap(), b"Yes");

    // The added text is flattened onto page 2 ("Jane Tester" as WinAnsi hex).
    let page2 = page_text(&doc, 2);
    assert!(page2.contains("/PRXf0 11 Tf"));
    assert!(page2.contains("<4A616E6520546573746572> Tj"));
}
