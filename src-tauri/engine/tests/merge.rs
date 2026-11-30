mod common;

use common::{fixture, fixture_doc, page_text, save};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use pdf_engine::*;

fn page(source: usize, page: u32) -> MergePage {
    MergePage { source, page }
}

fn run(sources: &[MergeSource], pages: &[MergePage]) -> Result<ExportOutput> {
    merge(&MergeRequest {
        sources,
        pages,
        compression: Compression::Off,
    })
}

/// Follows a reference (if any) to the object it names.
fn deref<'a>(doc: &'a Document, obj: &'a Object) -> &'a Object {
    match obj {
        Object::Reference(id) => doc.get_object(*id).expect("reference must resolve"),
        other => other,
    }
}

/// The object id of the `/F1` font reachable from a page's own `/Resources`.
fn page_font(doc: &Document, page_id: ObjectId) -> ObjectId {
    let page = doc.get_dictionary(page_id).unwrap();
    let resources = deref(doc, page.get(b"Resources").unwrap()).as_dict().unwrap();
    let fonts = deref(doc, resources.get(b"Font").unwrap()).as_dict().unwrap();
    let font_id = fonts.get(b"F1").unwrap().as_reference().unwrap();
    let font = doc.get_dictionary(font_id).unwrap();
    assert_eq!(font.get(b"BaseFont").unwrap().as_name().unwrap(), b"Helvetica");
    font_id
}

#[test]
fn merges_in_requested_order() {
    let a = fixture(3, "A");
    let b = fixture(2, "B");
    let sources = [MergeSource { name: "a.pdf", bytes: &a }, MergeSource { name: "b.pdf", bytes: &b }];
    let out = run(&sources, &[page(1, 2), page(0, 1), page(0, 3), page(1, 1)]).unwrap();
    assert_eq!(out.page_count, 4);
    assert!(out.warnings.is_empty());

    let doc = Document::load_mem(&out.bytes).unwrap();
    assert_eq!(doc.get_pages().len(), 4);
    for (position, expected) in [(1, "(B2)"), (2, "(A1)"), (3, "(A3)"), (4, "(B1)")] {
        let text = page_text(&doc, position);
        assert!(text.contains(expected), "page {position} should show {expected}, got {text:?}");
    }
}

#[test]
fn merge_keeps_each_sources_resources() {
    let a = fixture(3, "A");
    let b = fixture(2, "B");
    let sources = [MergeSource { name: "a.pdf", bytes: &a }, MergeSource { name: "b.pdf", bytes: &b }];
    let out = run(&sources, &[page(1, 2), page(0, 1), page(0, 3), page(1, 1)]).unwrap();

    let doc = Document::load_mem(&out.bytes).unwrap();
    let pages = doc.get_pages();
    let fonts: Vec<ObjectId> = (1..=4).map(|n| page_font(&doc, pages[&n])).collect();
    // Both fixtures use identical object ids; after merging, each source keeps its own font.
    assert_eq!(fonts[0], fonts[3], "B pages share B's font");
    assert_eq!(fonts[1], fonts[2], "A pages share A's font");
    assert_ne!(fonts[0], fonts[1], "A and B fonts must not collide");
}

#[test]
fn inherited_attributes_survive() {
    let a = fixture(3, "A");
    let b = fixture(2, "B");
    let sources = [MergeSource { name: "a.pdf", bytes: &a }, MergeSource { name: "b.pdf", bytes: &b }];
    let out = run(&sources, &[page(1, 2), page(0, 1), page(0, 3), page(1, 1)]).unwrap();

    let doc = Document::load_mem(&out.bytes).unwrap();
    let letter = vec![Object::Integer(0), Object::Integer(0), Object::Integer(612), Object::Integer(792)];
    for (n, id) in doc.get_pages() {
        let dict = doc.get_dictionary(id).unwrap();
        assert_eq!(dict.get(b"MediaBox").unwrap().as_array().unwrap(), &letter, "page {n} MediaBox");
        assert!(dict.has(b"Resources"), "page {n} must carry its own /Resources");
    }
}

#[test]
fn rejects_bad_requests() {
    let a = fixture(3, "A");
    let sources = [MergeSource { name: "a.pdf", bytes: &a }];
    let cases: [(&[MergePage], &str); 4] = [
        (&[], "no pages to merge"),
        (&[page(5, 1)], "source 5 out of range"),
        (&[page(0, 9)], "page 9 out of range 1..=3 in a.pdf"),
        (&[page(0, 1), page(0, 1)], "page 1 of a.pdf listed twice"),
    ];
    for (pages, expected) in cases {
        let err = run(&sources, pages).expect_err(expected);
        assert!(matches!(err, EngineError::InvalidRequest(_)), "{err:?}");
        assert!(err.to_string().contains(expected), "{err} should contain {expected:?}");
    }
}

#[test]
fn refuses_encrypted_source() {
    let a = fixture(1, "A");
    let mut locked = fixture_doc(1, "L");
    let mut encrypt = Dictionary::new();
    encrypt.set("Filter", Object::Name(b"Standard".to_vec()));
    locked.trailer.set("Encrypt", Object::Dictionary(encrypt));
    let locked = save(&mut locked);

    let sources = [MergeSource { name: "a.pdf", bytes: &a }, MergeSource { name: "locked.pdf", bytes: &locked }];
    let err = run(&sources, &[page(0, 1), page(1, 1)]).unwrap_err();
    assert!(matches!(err, EngineError::Encrypted { .. }), "{err:?}");
    assert!(err.to_string().contains("locked.pdf"), "{err}");
}

#[test]
fn warns_about_dropped_forms() {
    let a = fixture(1, "A");
    let mut form = fixture_doc(2, "F");
    let mut acroform = Dictionary::new();
    acroform.set("Fields", Object::Array(vec![]));
    form.catalog_mut().unwrap().set("AcroForm", Object::Dictionary(acroform));
    let form = save(&mut form);

    let sources = [MergeSource { name: "a.pdf", bytes: &a }, MergeSource { name: "form.pdf", bytes: &form }];
    let out = run(&sources, &[page(1, 1), page(0, 1), page(1, 2)]).unwrap();
    assert_eq!(
        out.warnings,
        vec!["Bookmarks and fillable form fields from form.pdf are not carried over.".to_string()]
    );
}

#[test]
fn unselected_pages_are_not_in_output() {
    let mut a = fixture_doc(3, "A");
    let pages = a.get_pages();
    let (p1, p3) = (pages[&1], pages[&3]);
    let rect = Object::Array(vec![0.into(), 0.into(), 100.into(), 100.into()]);
    let fit = |page| Object::Array(vec![Object::Reference(page), Object::Name(b"Fit".to_vec())]);

    let mut dest_link = Dictionary::new();
    dest_link.set("Type", Object::Name(b"Annot".to_vec()));
    dest_link.set("Subtype", Object::Name(b"Link".to_vec()));
    dest_link.set("Rect", rect.clone());
    dest_link.set("Dest", fit(p3));
    let dest_link = a.add_object(dest_link);

    let mut goto = Dictionary::new();
    goto.set("S", Object::Name(b"GoTo".to_vec()));
    goto.set("D", fit(p3));
    let mut action_link = Dictionary::new();
    action_link.set("Subtype", Object::Name(b"Link".to_vec()));
    action_link.set("Rect", rect);
    action_link.set("A", Object::Dictionary(goto));

    a.get_dictionary_mut(p1)
        .unwrap()
        .set("Annots", Object::Array(vec![Object::Reference(dest_link), Object::Dictionary(action_link)]));
    let a = save(&mut a);

    let sources = [MergeSource { name: "a.pdf", bytes: &a }];
    let out = run(&sources, &[page(0, 1), page(0, 2)]).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();

    let output_pages: Vec<ObjectId> = doc.get_pages().values().copied().collect();
    assert_eq!(output_pages.len(), 2);
    for (id, object) in &doc.objects {
        let dict = match object {
            Object::Dictionary(d) => d,
            Object::Stream(s) => {
                let content = s.decompressed_content().unwrap_or_else(|_| s.content.clone());
                assert!(
                    !String::from_utf8_lossy(&content).contains("(A3)"),
                    "stream {id:?} still holds page 3's content"
                );
                &s.dict
            }
            _ => continue,
        };
        if matches!(dict.get(b"Type"), Ok(Object::Name(n)) if n == b"Page") {
            assert!(output_pages.contains(id), "unselected page object {id:?} is in the output");
        }
    }

    // The links stay (their appearance is untouched) but no longer point anywhere.
    let annots = doc.get_dictionary(output_pages[0]).unwrap().get(b"Annots").unwrap().as_array().unwrap();
    assert_eq!(annots.len(), 2);
    for annot in annots {
        let dict = deref(&doc, annot).as_dict().unwrap();
        assert!(!dict.has(b"Dest") && !dict.has(b"A"), "{dict:?}");
    }
}

/// True if `needle` occurs in any string value or (decompressed) stream of the document.
fn contains_anywhere(doc: &Document, needle: &str) -> bool {
    fn walk(obj: &Object, needle: &str) -> bool {
        match obj {
            Object::String(bytes, _) | Object::Name(bytes) => String::from_utf8_lossy(bytes).contains(needle),
            Object::Array(items) => items.iter().any(|i| walk(i, needle)),
            Object::Dictionary(d) => d.iter().any(|(_, v)| walk(v, needle)),
            Object::Stream(s) => {
                let content = s.decompressed_content().unwrap_or_else(|_| s.content.clone());
                String::from_utf8_lossy(&content).contains(needle) || s.dict.iter().any(|(_, v)| walk(v, needle))
            }
            _ => false,
        }
    }
    doc.objects.values().any(|o| walk(o, needle))
}

#[test]
fn unselected_pages_form_fields_are_not_in_output() {
    let mut a = fixture_doc(3, "A");
    let pages = a.get_pages();
    let (p1, p3) = (pages[&1], pages[&3]);
    let parent = a.new_object_id();

    let widget = |a: &mut Document, page, value: &str, appearance: &str| {
        let ap = a.add_object(Stream::new(Dictionary::new(), format!("BT ({appearance}) Tj ET").into_bytes()));
        let mut ap_dict = Dictionary::new();
        ap_dict.set("N", Object::Reference(ap));
        let mut w = Dictionary::new();
        w.set("Type", Object::Name(b"Annot".to_vec()));
        w.set("Subtype", Object::Name(b"Widget".to_vec()));
        w.set("FT", Object::Name(b"Tx".to_vec()));
        w.set("T", Object::string_literal(value.to_lowercase()));
        w.set("V", Object::string_literal(value));
        w.set("Rect", Object::Array(vec![0.into(), 0.into(), 100.into(), 20.into()]));
        w.set("P", Object::Reference(page));
        w.set("Parent", Object::Reference(parent));
        w.set("AP", Object::Dictionary(ap_dict));
        let id = a.add_object(w);
        a.get_dictionary_mut(page).unwrap().set("Annots", Object::Array(vec![Object::Reference(id)]));
        id
    };
    let w1 = widget(&mut a, p1, "VALUE_ONE", "AP_ONE");
    let w3 = widget(&mut a, p3, "SECRET_THREE", "AP_SECRET_THREE");

    let mut field = Dictionary::new();
    field.set("T", Object::string_literal("topmostSubform[0]"));
    field.set("Kids", Object::Array(vec![Object::Reference(w1), Object::Reference(w3)]));
    a.objects.insert(parent, Object::Dictionary(field));
    let mut acroform = Dictionary::new();
    acroform.set("Fields", Object::Array(vec![Object::Reference(parent)]));
    a.catalog_mut().unwrap().set("AcroForm", Object::Dictionary(acroform));
    let a = save(&mut a);

    let sources = [MergeSource { name: "a.pdf", bytes: &a }];
    let out = run(&sources, &[page(0, 1)]).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();

    assert!(contains_anywhere(&doc, "VALUE_ONE") && contains_anywhere(&doc, "AP_ONE"), "kept widget survives");
    assert!(!contains_anywhere(&doc, "SECRET_THREE"), "page 3's field value or appearance leaked");
}

#[test]
fn dangling_references_do_not_alias_other_sources() {
    // A is large enough that, renumbered first, it owns object 98 (a content stream).
    let a = fixture(50, "A");
    let mut b = fixture_doc(1, "B");
    let resources = b.get_dictionary(b.get_pages()[&1]).unwrap().get(b"Parent").unwrap().as_reference().unwrap();
    let resources = b.get_dictionary(resources).unwrap().get(b"Resources").unwrap().as_reference().unwrap();
    let fonts = b.get_dictionary_mut(resources).unwrap().get_mut(b"Font").unwrap().as_dict_mut().unwrap();
    fonts.set("F2", Object::Reference((98, 0)));
    let b = save(&mut b);

    let sources = [MergeSource { name: "a.pdf", bytes: &a }, MergeSource { name: "b.pdf", bytes: &b }];
    let out = run(&sources, &[page(0, 1), page(1, 1)]).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();

    let b_page = doc.get_dictionary(doc.get_pages()[&2]).unwrap();
    let resources = deref(&doc, b_page.get(b"Resources").unwrap()).as_dict().unwrap();
    let fonts = deref(&doc, resources.get(b"Font").unwrap()).as_dict().unwrap();
    if let Ok(Object::Reference(id)) = fonts.get(b"F2") {
        assert!(!doc.objects.contains_key(id), "B's dangling 98 0 R now resolves to {id:?} from another source");
    }
    for n in 2..=50 {
        assert!(!contains_anywhere(&doc, &format!("(A{n})")), "A page {n} content pulled in");
    }
}

fn merge_with(sources: &[MergeSource], pages: &[MergePage], compression: Compression) -> ExportOutput {
    merge(&MergeRequest { sources, pages, compression }).unwrap()
}

#[test]
fn off_keeps_content_streams_identical() {
    let a = fixture(2, "A");
    let sources = [MergeSource { name: "a.pdf", bytes: &a }];
    let out = merge_with(&sources, &[page(0, 1), page(0, 2)], Compression::Off);
    let src = Document::load_mem(&a).unwrap();
    let merged = Document::load_mem(&out.bytes).unwrap();
    let src_id = src.get_pages()[&1];
    let out_id = merged.get_pages()[&1];
    assert_eq!(src.get_page_content(src_id).unwrap(), merged.get_page_content(out_id).unwrap());
    // Off must leave the stream unfiltered.
    let contents = merged.get_dictionary(out_id).unwrap().get(b"Contents").unwrap().as_reference().unwrap();
    let stream = merged.get_object(contents).unwrap().as_stream().unwrap();
    assert!(stream.dict.get(b"Filter").is_err());
}

#[test]
fn lossless_is_not_larger_than_off() {
    let mut doc = fixture_doc(3, "A");
    let ids: Vec<ObjectId> = doc.get_pages().values().copied().collect();
    for (n, id) in ids.iter().enumerate() {
        // Bulk up the (unfiltered) content stream so Flate has something to win.
        let content_id = doc.get_dictionary(*id).unwrap().get(b"Contents").unwrap().as_reference().unwrap();
        let mut bytes = format!("BT /F1 24 Tf 72 700 Td (A{}) Tj ET\n", n + 1).into_bytes();
        bytes.extend("0 0 m 100 100 l S\n".repeat(200).into_bytes());
        doc.get_object_mut(content_id).unwrap().as_stream_mut().unwrap().set_content(bytes);

        let mut dict = Dictionary::new();
        dict.set("Type", Object::Name(b"XObject".to_vec()));
        dict.set("Subtype", Object::Name(b"Image".to_vec()));
        dict.set("Width", Object::Integer(64));
        dict.set("Height", Object::Integer(64));
        dict.set("ColorSpace", Object::Name(b"DeviceGray".to_vec()));
        dict.set("BitsPerComponent", Object::Integer(8));
        let thumb = doc.add_object(Stream::new(dict, vec![7u8; 64 * 64]));
        let page = doc.get_dictionary_mut(*id).unwrap();
        page.set("Thumb", Object::Reference(thumb));
        page.set("PieceInfo", Object::Dictionary(Dictionary::new()));
    }
    let a = save(&mut doc);
    let sources = [MergeSource { name: "a.pdf", bytes: &a }];
    let pages = [page(0, 1), page(0, 2), page(0, 3)];
    let off = merge_with(&sources, &pages, Compression::Off);
    let lossless = merge_with(&sources, &pages, Compression::Lossless);
    assert!(lossless.bytes.len() < off.bytes.len(), "{} !< {}", lossless.bytes.len(), off.bytes.len());

    let off_doc = Document::load_mem(&off.bytes).unwrap();
    let out = Document::load_mem(&lossless.bytes).unwrap();
    for (&n, &id) in &out.get_pages() {
        let dict = out.get_dictionary(id).unwrap();
        assert!(dict.get(b"Thumb").is_err());
        assert!(dict.get(b"PieceInfo").is_err());
        assert_eq!(page_text(&out, n), page_text(&off_doc, n));
    }
    // Off keeps them.
    let off_page = off_doc.get_dictionary(off_doc.get_pages()[&1]).unwrap();
    assert!(off_page.get(b"Thumb").is_ok());
}

// --- Normal / Strong: image recompression -------------------------------------------------

const WARN_IMAGES: &str = "Some images could not be compressed and were kept as they are.";

fn zlib(bytes: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(bytes).unwrap();
    enc.finish().unwrap()
}

fn image_dict(w: u32, h: u32, color_space: &str, filter: Option<&str>) -> Dictionary {
    let mut d = Dictionary::new();
    d.set("Type", Object::Name(b"XObject".to_vec()));
    d.set("Subtype", Object::Name(b"Image".to_vec()));
    d.set("Width", Object::Integer(w as i64));
    d.set("Height", Object::Integer(h as i64));
    d.set("ColorSpace", Object::Name(color_space.as_bytes().to_vec()));
    d.set("BitsPerComponent", Object::Integer(8));
    if let Some(f) = filter {
        d.set("Filter", Object::Name(f.as_bytes().to_vec()));
    }
    d
}

/// Smooth, noise-free RGB gradient.
fn gradient(w: u32, h: u32) -> Vec<u8> {
    let mut px = Vec::with_capacity((w * h * 3) as usize);
    for y in 0..h {
        for x in 0..w {
            px.push((x * 255 / (w - 1)) as u8);
            px.push((y * 255 / (h - 1)) as u8);
            px.push(((x + y) * 255 / (w + h - 2)) as u8);
        }
    }
    px
}

fn jpeg(img: &::image::DynamicImage, quality: u8) -> Vec<u8> {
    let mut out = Vec::new();
    ::image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality)
        .encode(img.as_bytes(), img.width(), img.height(), img.color().into())
        .unwrap();
    out
}

/// A one-page Letter PDF whose page draws the image XObjects `build` returns; `build` may
/// add further objects (such as masks) to the document.
fn image_pdf(build: impl FnOnce(&mut Document) -> Vec<(&'static str, Stream)>) -> Vec<u8> {
    let mut doc = fixture_doc(1, "I");
    let mut xobjects = Dictionary::new();
    let mut content = String::from("BT /F1 24 Tf 72 700 Td (I1) Tj ET\n");
    for (name, stream) in build(&mut doc) {
        xobjects.set(name, Object::Reference(doc.add_object(stream)));
        content.push_str(&format!("q 100 0 0 100 0 0 cm /{name} Do Q\n"));
    }
    let pages_id = doc.catalog().unwrap().get(b"Pages").unwrap().as_reference().unwrap();
    let res_id = doc.get_dictionary(pages_id).unwrap().get(b"Resources").unwrap().as_reference().unwrap();
    doc.get_dictionary_mut(res_id).unwrap().set("XObject", Object::Dictionary(xobjects));
    let page_id = doc.get_pages()[&1];
    let content_id = doc.get_dictionary(page_id).unwrap().get(b"Contents").unwrap().as_reference().unwrap();
    doc.get_object_mut(content_id).unwrap().as_stream_mut().unwrap().set_content(content.into_bytes());
    save(&mut doc)
}

/// The brief's fixture: big Flate gradient, big q95 JPEG, big unfiltered gray, small RGB,
/// CMYK, and an image with a soft mask. Built once: it is slow in debug builds.
fn images_fixture() -> &'static [u8] {
    static BYTES: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
    BYTES.get_or_init(|| {
        image_pdf(|doc| {
            let grad = Stream::new(
                image_dict(2400, 2400, "DeviceRGB", Some("FlateDecode")),
                zlib(&gradient(2400, 2400)),
            );

            let photo = ::image::RgbImage::from_fn(2400, 2400, |x, y| {
                let (fx, fy) = (x as f32 / 2400.0, y as f32 / 2400.0);
                let r = ((fx * 9.0).sin() * 0.5 + 0.5) * 255.0;
                let g = ((fy * 7.0).cos() * 0.5 + 0.5) * 255.0;
                let b = (((fx + fy) * 5.0).sin() * 0.5 + 0.5) * 255.0;
                ::image::Rgb([r as u8, g as u8, b as u8])
            });
            let photo = Stream::new(
                image_dict(2400, 2400, "DeviceRGB", Some("DCTDecode")),
                jpeg(&::image::DynamicImage::ImageRgb8(photo), 95),
            );

            let gray: Vec<u8> = (0..1800u32 * 1800).map(|i| ((i % 1800) * 255 / 1799) as u8).collect();
            let gray = Stream::new(image_dict(1800, 1800, "DeviceGray", None), gray);

            let small = Stream::new(image_dict(50, 50, "DeviceRGB", Some("FlateDecode")), zlib(&gradient(50, 50)));

            let cmyk: Vec<u8> = (0..64u32 * 64 * 4).map(|i| (i % 251) as u8).collect();
            let cmyk = Stream::new(image_dict(64, 64, "DeviceCMYK", Some("FlateDecode")), zlib(&cmyk));

            let mask: Vec<u8> = (0..300u32 * 300).map(|i| (i % 300) as u8).collect();
            let mask_id = doc.add_object(Stream::new(
                image_dict(300, 300, "DeviceGray", Some("FlateDecode")),
                zlib(&mask),
            ));
            let mut masked_dict = image_dict(300, 300, "DeviceRGB", Some("FlateDecode"));
            masked_dict.set("SMask", Object::Reference(mask_id));
            let masked = Stream::new(masked_dict, zlib(&gradient(300, 300)));

            vec![
                ("Grad", grad),
                ("Photo", photo),
                ("Gray", gray),
                ("Small", small),
                ("Cmyk", cmyk),
                ("Masked", masked),
            ]
        })
    })
}

/// The image XObject named `name` on page 1.
fn xobject<'a>(doc: &'a Document, name: &str) -> (ObjectId, &'a Stream) {
    let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
    let resources = match page.get(b"Resources") {
        Ok(r) => deref(doc, r).as_dict().unwrap(),
        Err(_) => {
            let parent = page.get(b"Parent").unwrap().as_reference().unwrap();
            deref(doc, doc.get_dictionary(parent).unwrap().get(b"Resources").unwrap()).as_dict().unwrap()
        }
    };
    let xobjects = deref(doc, resources.get(b"XObject").unwrap()).as_dict().unwrap();
    let id = xobjects.get(name.as_bytes()).unwrap().as_reference().unwrap();
    (id, doc.get_object(id).unwrap().as_stream().unwrap())
}

fn int(stream: &Stream, key: &[u8]) -> i64 {
    stream.dict.get(key).unwrap().as_i64().unwrap()
}

fn filter_name(stream: &Stream) -> Option<Vec<u8>> {
    stream.dict.get(b"Filter").ok().map(|f| f.as_name().unwrap().to_vec())
}

fn merge_images(compression: Compression) -> ExportOutput {
    let sources = [MergeSource { name: "img.pdf", bytes: images_fixture() }];
    merge_with(&sources, &[page(0, 1)], compression)
}

/// Asserts the named image is now a JPEG no larger than `max_side` whose data matches its
/// dictionary, and returns it decoded.
fn assert_jpeg(doc: &Document, name: &str, max_side: i64) -> ::image::DynamicImage {
    let (_, stream) = xobject(doc, name);
    assert_eq!(filter_name(stream).as_deref(), Some(&b"DCTDecode"[..]), "{name} not DCT");
    assert!(stream.dict.get(b"DecodeParms").is_err(), "{name} kept DecodeParms");
    let (w, h) = (int(stream, b"Width"), int(stream, b"Height"));
    assert!(w.max(h) <= max_side, "{name}: {w}x{h} > {max_side}");
    let img = ::image::load_from_memory_with_format(&stream.content, ::image::ImageFormat::Jpeg).unwrap();
    assert_eq!((img.width() as i64, img.height() as i64), (w, h));
    img
}

#[test]
fn normal_shrinks_large_images() {
    let lossless = merge_images(Compression::Lossless);
    let normal = merge_images(Compression::Normal);
    assert!(normal.bytes.len() < lossless.bytes.len(), "{} !< {}", normal.bytes.len(), lossless.bytes.len());
    assert!(normal.warnings.is_empty(), "{:?}", normal.warnings);

    let doc = Document::load_mem(&normal.bytes).unwrap();
    // ceil(150 × 792 / 72) = 1650
    let grad = assert_jpeg(&doc, "Grad", 1650);
    assert_eq!(grad.width(), 1650, "square image: the long side lands exactly on the target");
    assert!(matches!(grad, ::image::DynamicImage::ImageRgb8(_)));
    assert_jpeg(&doc, "Photo", 1650);
    let gray = assert_jpeg(&doc, "Gray", 1650);
    assert!(matches!(gray, ::image::DynamicImage::ImageLuma8(_)), "gray must stay gray: {:?}", gray.color());
    assert_eq!(xobject(&doc, "Gray").1.dict.get(b"ColorSpace").unwrap().as_name().unwrap(), b"DeviceGray");
}

#[test]
fn strong_is_smaller_than_normal() {
    let normal = merge_images(Compression::Normal);
    let strong = merge_images(Compression::Strong);
    assert!(strong.bytes.len() < normal.bytes.len(), "{} !< {}", strong.bytes.len(), normal.bytes.len());
    let doc = Document::load_mem(&strong.bytes).unwrap();
    // ceil(100 × 792 / 72) = 1100
    assert_jpeg(&doc, "Grad", 1100);
    assert_jpeg(&doc, "Photo", 1100);
    assert_jpeg(&doc, "Gray", 1100);
}

#[test]
fn never_upscales_small_images() {
    for level in [Compression::Normal, Compression::Strong] {
        let doc = Document::load_mem(&merge_images(level).bytes).unwrap();
        let (_, small) = xobject(&doc, "Small");
        assert_eq!((int(small, b"Width"), int(small, b"Height")), (50, 50));
    }
}

#[test]
fn skips_unsupported_images() {
    let src = Document::load_mem(images_fixture()).unwrap();
    let (_, before) = xobject(&src, "Cmyk");
    for level in [Compression::Normal, Compression::Strong] {
        let doc = Document::load_mem(&merge_images(level).bytes).unwrap();
        let (_, after) = xobject(&doc, "Cmyk");
        assert_eq!(after.content, before.content);
        assert_eq!(filter_name(after), filter_name(before));
    }
}

#[test]
fn keeps_smask() {
    let src = Document::load_mem(images_fixture()).unwrap();
    let (_, masked) = xobject(&src, "Masked");
    let mask_before = src
        .get_object(masked.dict.get(b"SMask").unwrap().as_reference().unwrap())
        .unwrap()
        .as_stream()
        .unwrap();
    for level in [Compression::Normal, Compression::Strong] {
        let doc = Document::load_mem(&merge_images(level).bytes).unwrap();
        let (_, masked) = xobject(&doc, "Masked");
        let id = masked.dict.get(b"SMask").unwrap().as_reference().unwrap();
        let mask = doc.get_object(id).unwrap().as_stream().unwrap();
        // The mask itself is never recompressed.
        assert_eq!(mask.content, mask_before.content);
        assert_eq!(filter_name(mask), filter_name(mask_before));
        assert_eq!(int(mask, b"Width"), 300);
    }
}

/// PNG-predicted rows (None, Sub, Up, Average, Paeth in turn), as `/Predictor 15` stores them.
fn png_predict(px: &[u8], row_len: usize, bpp: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let zero = vec![0u8; row_len];
    for (r, row) in px.chunks(row_len).enumerate() {
        let prev = if r == 0 { &zero[..] } else { &px[(r - 1) * row_len..r * row_len] };
        let kind = (r % 5) as u8;
        out.push(kind);
        for i in 0..row_len {
            let a = if i >= bpp { row[i - bpp] as i16 } else { 0 };
            let b = prev[i] as i16;
            let c = if i >= bpp { prev[i - bpp] as i16 } else { 0 };
            let pred = match kind {
                0 => 0,
                1 => a,
                2 => b,
                3 => (a + b) / 2,
                _ => {
                    let p = a + b - c;
                    let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
                    if pa <= pb && pa <= pc {
                        a
                    } else if pb <= pc {
                        b
                    } else {
                        c
                    }
                }
            };
            out.push((row[i] as i16 - pred) as u8);
        }
    }
    out
}

#[test]
fn png_predictor_images_decode_correctly() {
    let (w, h) = (2000u32, 2000u32);
    let px = gradient(w, h);
    let pdf = image_pdf(|_| {
        let mut dict = image_dict(w, h, "DeviceRGB", Some("FlateDecode"));
        let mut parms = Dictionary::new();
        parms.set("Predictor", Object::Integer(15));
        parms.set("Colors", Object::Integer(3));
        parms.set("Columns", Object::Integer(w as i64));
        dict.set("DecodeParms", Object::Dictionary(parms));
        vec![("Pred", Stream::new(dict, zlib(&png_predict(&px, (w * 3) as usize, 3))))]
    });

    let sources = [MergeSource { name: "pred.pdf", bytes: &pdf }];
    let out = merge_with(&sources, &[page(0, 1)], Compression::Normal);
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
    let doc = Document::load_mem(&out.bytes).unwrap();
    let img = assert_jpeg(&doc, "Pred", 1650).to_rgb8();
    // Interior samples must follow the source gradient.
    for (sx, sy) in [(200u32, 300u32), (800, 1200), (1400, 400), (1500, 1500)] {
        let (ox, oy) = (sx * w / img.width(), sy * h / img.height());
        let expected = &px[((oy * w + ox) * 3) as usize..][..3];
        let got = img.get_pixel(sx, sy).0;
        for c in 0..3 {
            assert!((got[c] as i16 - expected[c] as i16).abs() <= 12, "({sx},{sy}) {got:?} vs {expected:?}");
        }
    }
}

#[test]
fn undecodable_images_warn_once() {
    let pdf = image_pdf(|_| {
        vec![
            ("A", Stream::new(image_dict(2000, 2000, "DeviceRGB", Some("FlateDecode")), b"not zlib data".to_vec())),
            ("B", Stream::new(image_dict(2000, 2000, "DeviceRGB", Some("DCTDecode")), b"not a jpeg".to_vec())),
        ]
    });
    let src = Document::load_mem(&pdf).unwrap();
    let sources = [MergeSource { name: "broken.pdf", bytes: &pdf }];
    let out = merge_with(&sources, &[page(0, 1)], Compression::Strong);
    assert_eq!(out.warnings, vec![WARN_IMAGES.to_string()]);
    let doc = Document::load_mem(&out.bytes).unwrap();
    for name in ["A", "B"] {
        assert_eq!(xobject(&doc, name).1.content, xobject(&src, name).1.content);
    }
}

// --- Removed pages' resources and form fields ----------------------------------------------

/// A two-page source whose pages share one indirect `/Resources` listing `/Im1` and `/Im2`.
/// Page 1 shows `page1` (which may draw `/Im1` directly or through a form), page 2 draws
/// `/Im2`, whose samples spell `IMAGE_TWO_SECRET`. `extra` may add more XObjects.
fn shared_resources_pdf(page1: &str, extra: impl FnOnce(&mut Document, &mut Dictionary, ObjectId)) -> Vec<u8> {
    let mut doc = fixture_doc(2, "S");
    let pages_id = doc.catalog().unwrap().get(b"Pages").unwrap().as_reference().unwrap();
    let res_id = doc.get_dictionary(pages_id).unwrap().get(b"Resources").unwrap().as_reference().unwrap();
    let im1 = doc.add_object(Stream::new(image_dict(4, 4, "DeviceGray", None), b"IMAGE_ONE_KEPT__".to_vec()));
    let im2 = doc.add_object(Stream::new(image_dict(4, 4, "DeviceGray", None), b"IMAGE_TWO_SECRET".to_vec()));
    let mut xobjects = Dictionary::new();
    xobjects.set("Im1", Object::Reference(im1));
    xobjects.set("Im2", Object::Reference(im2));
    extra(&mut doc, &mut xobjects, res_id);
    let xobjects_id = doc.add_object(xobjects);
    doc.get_dictionary_mut(res_id).unwrap().set("XObject", Object::Reference(xobjects_id));
    let pages = doc.get_pages();
    let page2 = "q 10 0 0 10 0 0 cm /Im2 Do Q BT /F1 24 Tf 72 700 Td (S2) Tj ET";
    for (n, content) in [(1, page1), (2, page2)] {
        let content_id = doc.get_dictionary(pages[&n]).unwrap().get(b"Contents").unwrap().as_reference().unwrap();
        doc.get_object_mut(content_id).unwrap().as_stream_mut().unwrap().set_content(content.as_bytes().to_vec());
    }
    save(&mut doc)
}

fn form(doc: &mut Document, content: &[u8], resources: Option<ObjectId>) -> ObjectId {
    let mut dict = Dictionary::new();
    dict.set("Type", Object::Name(b"XObject".to_vec()));
    dict.set("Subtype", Object::Name(b"Form".to_vec()));
    dict.set("BBox", Object::Array(vec![0.into(), 0.into(), 10.into(), 10.into()]));
    if let Some(res) = resources {
        dict.set("Resources", Object::Reference(res));
    }
    doc.add_object(Stream::new(dict, content.to_vec()))
}

#[test]
fn removed_pages_images_in_shared_resources_are_not_in_output() {
    let pdf = shared_resources_pdf("q 10 0 0 10 0 0 cm /Im1 Do Q BT /F1 24 Tf 72 700 Td (S1) Tj ET", |_, _, _| {});
    let sources = [MergeSource { name: "s.pdf", bytes: &pdf }];
    for compression in [Compression::Off, Compression::Lossless] {
        let out = merge_with(&sources, &[page(0, 1)], compression);
        let doc = Document::load_mem(&out.bytes).unwrap();
        assert!(!contains_anywhere(&doc, "IMAGE_TWO_SECRET"), "{compression:?}: page 2's image leaked");
        let (_, im1) = xobject(&doc, "Im1");
        assert_eq!(im1.decompressed_content().unwrap_or_else(|_| im1.content.clone()), b"IMAGE_ONE_KEPT__");
        page_font(&doc, doc.get_pages()[&1]);
        assert!(page_text(&doc, 1).contains("(S1)"));
    }
}

#[test]
fn removed_pages_images_reached_through_forms_are_not_in_output() {
    // Page 1 draws /Fm1 (own /Resources = the shared dict, as some producers write it),
    // which draws /Fm2 (no /Resources: it uses its parent's), which draws /Im1.
    let pdf = shared_resources_pdf("/Fm1 Do", |doc, xobjects, res_id| {
        let fm2 = form(doc, b"/Im1 Do", None);
        let fm1 = form(doc, b"/Fm2 Do BT /F1 24 Tf 72 700 Td (S1) Tj ET", Some(res_id));
        xobjects.set("Fm1", Object::Reference(fm1));
        xobjects.set("Fm2", Object::Reference(fm2));
    });
    let sources = [MergeSource { name: "s.pdf", bytes: &pdf }];
    let out = merge_with(&sources, &[page(0, 1)], Compression::Off);
    let doc = Document::load_mem(&out.bytes).unwrap();
    assert!(!contains_anywhere(&doc, "IMAGE_TWO_SECRET"), "page 2's image leaked");
    assert!(contains_anywhere(&doc, "IMAGE_ONE_KEPT__"), "page 1's image (through forms) must stay");
    // The form's own resources still resolve /F1 and /Fm2.
    let (_, fm1) = xobject(&doc, "Fm1");
    let res = deref(&doc, fm1.dict.get(b"Resources").unwrap()).as_dict().unwrap();
    assert!(deref(&doc, res.get(b"Font").unwrap()).as_dict().unwrap().has(b"F1"));
    assert!(deref(&doc, res.get(b"XObject").unwrap()).as_dict().unwrap().has(b"Fm2"));
}

#[test]
fn undecodable_content_keeps_resources() {
    let pdf = shared_resources_pdf("q 10 0 0 10 0 0 cm /Im1 Do Q", |_, _, _| {});
    let mut doc = Document::load_mem(&pdf).unwrap();
    let content_id = doc.get_dictionary(doc.get_pages()[&1]).unwrap().get(b"Contents").unwrap().as_reference().unwrap();
    let stream = doc.get_object_mut(content_id).unwrap().as_stream_mut().unwrap();
    stream.dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
    stream.set_content(b"not zlib".to_vec());
    let pdf = save(&mut doc);
    let sources = [MergeSource { name: "s.pdf", bytes: &pdf }];
    let out = merge_with(&sources, &[page(0, 1)], Compression::Off);
    let doc = Document::load_mem(&out.bytes).unwrap();
    assert!(contains_anywhere(&doc, "IMAGE_TWO_SECRET"), "unreadable content: resources must be kept whole");
}

#[test]
fn removed_pages_fields_under_indirect_kids_are_not_in_output() {
    let mut a = fixture_doc(2, "A");
    let pages = a.get_pages();
    let (p1, p2) = (pages[&1], pages[&2]);
    let root = a.new_object_id();

    // root field -(indirect /Kids)-> field -> widget, one branch per page.
    let branch = |a: &mut Document, page, name: &str, value: &str| {
        let field = a.new_object_id();
        let mut w = Dictionary::new();
        w.set("Type", Object::Name(b"Annot".to_vec()));
        w.set("Subtype", Object::Name(b"Widget".to_vec()));
        w.set("Rect", Object::Array(vec![0.into(), 0.into(), 100.into(), 20.into()]));
        w.set("P", Object::Reference(page));
        w.set("Parent", Object::Reference(field));
        let w = a.add_object(w);
        let mut f = Dictionary::new();
        f.set("FT", Object::Name(b"Tx".to_vec()));
        f.set("T", Object::string_literal(name));
        f.set("V", Object::string_literal(value));
        f.set("Parent", Object::Reference(root));
        f.set("Kids", Object::Array(vec![Object::Reference(w)]));
        a.objects.insert(field, Object::Dictionary(f));
        a.get_dictionary_mut(page).unwrap().set("Annots", Object::Array(vec![Object::Reference(w)]));
        field
    };
    let f1 = branch(&mut a, p1, "one", "VISIBLE_ONE");
    let f2 = branch(&mut a, p2, "two", "SECRET");
    let kids = a.add_object(Object::Array(vec![Object::Reference(f1), Object::Reference(f2)]));
    let mut root_field = Dictionary::new();
    root_field.set("T", Object::string_literal("form"));
    root_field.set("Kids", Object::Reference(kids));
    a.objects.insert(root, Object::Dictionary(root_field));
    let mut acroform = Dictionary::new();
    acroform.set("Fields", Object::Array(vec![Object::Reference(root)]));
    a.catalog_mut().unwrap().set("AcroForm", Object::Dictionary(acroform));
    let a = save(&mut a);

    let sources = [MergeSource { name: "a.pdf", bytes: &a }];
    let out = run(&sources, &[page(0, 1)]).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();
    assert!(contains_anywhere(&doc, "VISIBLE_ONE"), "kept field survives");
    assert!(!contains_anywhere(&doc, "SECRET"), "removed page's sibling field leaked");
}

#[test]
fn lossless_drops_stray_decode_parms_on_unfiltered_streams() {
    let mut doc = fixture_doc(1, "P");
    let content_id = doc.get_dictionary(doc.get_pages()[&1]).unwrap().get(b"Contents").unwrap().as_reference().unwrap();
    let stream = doc.get_object_mut(content_id).unwrap().as_stream_mut().unwrap();
    let mut content = b"BT /F1 24 Tf 72 700 Td (P1) Tj ET\n".to_vec();
    content.extend(b"0 0 m 100 100 l S\n".repeat(100));
    stream.set_content(content.clone());
    let mut parms = Dictionary::new();
    parms.set("Predictor", Object::Integer(12));
    parms.set("Columns", Object::Integer(4));
    stream.dict.set("DecodeParms", Object::Dictionary(parms));
    let pdf = save(&mut doc);

    let sources = [MergeSource { name: "p.pdf", bytes: &pdf }];
    let out = merge_with(&sources, &[page(0, 1)], Compression::Lossless);
    let merged = Document::load_mem(&out.bytes).unwrap();
    let id = merged.get_dictionary(merged.get_pages()[&1]).unwrap().get(b"Contents").unwrap().as_reference().unwrap();
    let stream = merged.get_object(id).unwrap().as_stream().unwrap();
    assert!(stream.dict.get(b"Filter").is_ok(), "the content stream should have been compressed");
    assert_eq!(stream.decompressed_content().unwrap(), content);
}

#[test]
fn names_after_unparsable_content_are_kept() {
    // lopdf's content parser stops silently at a form feed or an out-of-range integer;
    // viewers keep going, so /F1 must survive.
    for page1 in [
        "q 10 0 0 10 0 0 cm /Im1 Do Q \x0C BT /F1 12 Tf (S1) Tj ET",
        "q 10 0 0 10 0 0 cm /Im1 Do Q BT 99999999999999999999999 0 Td /F1 12 Tf (S1) Tj ET",
        "q 10 0 0 10 0 0 cm /Im1 Do Q BT /F#31 12 Tf (S1) Tj ET",
    ] {
        let pdf = shared_resources_pdf(page1, |_, _, _| {});
        let sources = [MergeSource { name: "s.pdf", bytes: &pdf }];
        let out = merge_with(&sources, &[page(0, 1)], Compression::Off);
        let doc = Document::load_mem(&out.bytes).unwrap();
        page_font(&doc, doc.get_pages()[&1]);
        assert!(contains_anywhere(&doc, "IMAGE_ONE_KEPT__"), "{page1:?}");
        assert!(!contains_anywhere(&doc, "IMAGE_TWO_SECRET"), "{page1:?}: still trimmed");
    }
}

/// Page 1 draws `/Im1` plus `page1`; `extra` adds a resource user that has no `/Resources`
/// of its own. Asserts page 1 keeps its full resources (so the otherwise unused `/Im2`).
fn assert_keeps_full_resources(page1: &str, extra: impl FnOnce(&mut Document, ObjectId)) {
    let content = format!("q 10 0 0 10 0 0 cm /Im1 Do Q {page1}");
    let pdf = shared_resources_pdf(&content, |doc, _, res_id| extra(doc, res_id));
    let sources = [MergeSource { name: "s.pdf", bytes: &pdf }];
    let out = merge_with(&sources, &[page(0, 1)], Compression::Off);
    let doc = Document::load_mem(&out.bytes).unwrap();
    assert!(contains_anywhere(&doc, "IMAGE_TWO_SECRET"), "{page1:?}: page resources must be kept whole");
}

fn set_resource(doc: &mut Document, res_id: ObjectId, category: &str, name: &str, value: Object) {
    let res = doc.get_dictionary_mut(res_id).unwrap();
    if res.get(category.as_bytes()).is_err() {
        res.set(category, Object::Dictionary(Dictionary::new()));
    }
    res.get_mut(category.as_bytes()).unwrap().as_dict_mut().unwrap().set(name, value);
}

#[test]
fn type3_font_without_resources_keeps_page_resources() {
    assert_keeps_full_resources("BT /T3 12 Tf (a) Tj ET", |doc, res_id| {
        let glyph = doc.add_object(Stream::new(Dictionary::new(), b"0 0 d0 /Im2 Do".to_vec()));
        let mut procs = Dictionary::new();
        procs.set("a", Object::Reference(glyph));
        let mut font = Dictionary::new();
        font.set("Type", Object::Name(b"Font".to_vec()));
        font.set("Subtype", Object::Name(b"Type3".to_vec()));
        font.set("CharProcs", Object::Dictionary(procs));
        let font = doc.add_object(font);
        set_resource(doc, res_id, "Font", "T3", Object::Reference(font));
    });
}

#[test]
fn appearance_without_resources_keeps_page_resources() {
    for in_state_dict in [false, true] {
        assert_keeps_full_resources("", |doc, _| {
            let ap = form(doc, b"/Im2 Do", None);
            let mut ap_dict = Dictionary::new();
            if in_state_dict {
                let mut states = Dictionary::new();
                states.set("On", Object::Reference(ap));
                ap_dict.set("N", Object::Dictionary(states));
            } else {
                ap_dict.set("N", Object::Reference(ap));
            }
            let mut annot = Dictionary::new();
            annot.set("Type", Object::Name(b"Annot".to_vec()));
            annot.set("Subtype", Object::Name(b"Square".to_vec()));
            annot.set("Rect", Object::Array(vec![0.into(), 0.into(), 10.into(), 10.into()]));
            annot.set("AP", Object::Dictionary(ap_dict));
            let annot = doc.add_object(annot);
            let p1 = doc.get_pages()[&1];
            doc.get_dictionary_mut(p1).unwrap().set("Annots", Object::Array(vec![Object::Reference(annot)]));
        });
    }
}

#[test]
fn soft_mask_group_without_resources_keeps_page_resources() {
    assert_keeps_full_resources("/GS1 gs", |doc, res_id| {
        let group = form(doc, b"/Im2 Do", None);
        let mut smask = Dictionary::new();
        smask.set("S", Object::Name(b"Luminosity".to_vec()));
        smask.set("G", Object::Reference(group));
        let mut gs = Dictionary::new();
        gs.set("SMask", Object::Dictionary(smask));
        set_resource(doc, res_id, "ExtGState", "GS1", Object::Dictionary(gs));
    });
}

#[test]
fn tiling_pattern_without_resources_keeps_page_resources() {
    assert_keeps_full_resources("/Pattern cs /P1 scn 0 0 10 10 re f", |doc, res_id| {
        let mut dict = Dictionary::new();
        dict.set("Type", Object::Name(b"Pattern".to_vec()));
        dict.set("PatternType", Object::Integer(1));
        dict.set("PaintType", Object::Integer(1));
        dict.set("TilingType", Object::Integer(1));
        dict.set("BBox", Object::Array(vec![0.into(), 0.into(), 10.into(), 10.into()]));
        dict.set("XStep", Object::Integer(10));
        dict.set("YStep", Object::Integer(10));
        let pattern = doc.add_object(Stream::new(dict, b"/Im2 Do".to_vec()));
        set_resource(doc, res_id, "Pattern", "P1", Object::Reference(pattern));
    });
}
