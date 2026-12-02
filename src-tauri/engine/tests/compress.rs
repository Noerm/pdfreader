mod common;

use std::io::Write;

use common::{fixture_doc, page_text, save};
use lopdf::{Dictionary, Document, Object, Stream};
use pdf_engine::*;

const LEVELS: [Compression; 4] = [Compression::Off, Compression::Lossless, Compression::Normal, Compression::Strong];

/// A 3-page fixture with a bookmark and a (field-less) AcroForm in its catalog.
fn with_outline_and_form() -> Vec<u8> {
    let mut doc = fixture_doc(3, "C");
    let first_page = doc.get_pages()[&1];
    let outlines_id = doc.new_object_id();
    let mut item = Dictionary::new();
    item.set("Title", Object::string_literal("Chapter 1"));
    item.set("Parent", Object::Reference(outlines_id));
    item.set("Dest", Object::Array(vec![Object::Reference(first_page), Object::Name(b"Fit".to_vec())]));
    let item_id = doc.add_object(item);
    let mut outlines = Dictionary::new();
    outlines.set("Type", Object::Name(b"Outlines".to_vec()));
    outlines.set("First", Object::Reference(item_id));
    outlines.set("Last", Object::Reference(item_id));
    outlines.set("Count", Object::Integer(1));
    doc.objects.insert(outlines_id, Object::Dictionary(outlines));

    let mut acroform = Dictionary::new();
    acroform.set("Fields", Object::Array(vec![]));
    let catalog = doc.catalog_mut().unwrap();
    catalog.set("Outlines", Object::Reference(outlines_id));
    catalog.set("AcroForm", Object::Dictionary(acroform));
    save(&mut doc)
}

/// A 1-page fixture drawing one large, Flate-compressed RGB gradient (compresses well as JPEG).
fn with_large_image() -> Vec<u8> {
    let (w, h) = (1600u32, 1600u32);
    let mut pixels = Vec::with_capacity((w * h * 3) as usize);
    for y in 0..h {
        for x in 0..w {
            let fx = x as f32 / w as f32;
            let fy = y as f32 / h as f32;
            pixels.extend([
                (((fx * 9.0).sin() * 0.5 + 0.5) * 255.0) as u8,
                (((fy * 7.0).cos() * 0.5 + 0.5) * 255.0) as u8,
                ((((fx + fy) * 5.0).sin() * 0.5 + 0.5) * 255.0) as u8,
            ]);
        }
    }
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    z.write_all(&pixels).unwrap();

    let mut dict = Dictionary::new();
    dict.set("Type", Object::Name(b"XObject".to_vec()));
    dict.set("Subtype", Object::Name(b"Image".to_vec()));
    dict.set("Width", Object::Integer(w as i64));
    dict.set("Height", Object::Integer(h as i64));
    dict.set("ColorSpace", Object::Name(b"DeviceRGB".to_vec()));
    dict.set("BitsPerComponent", Object::Integer(8));
    dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));

    let mut doc = fixture_doc(1, "I");
    let image_id = doc.add_object(Stream::new(dict, z.finish().unwrap()));
    let page_id = doc.get_pages()[&1];
    let mut xobjects = Dictionary::new();
    xobjects.set("Im1", Object::Reference(image_id));
    let mut resources = Dictionary::new();
    resources.set("XObject", Object::Dictionary(xobjects));
    let mut fonts = Dictionary::new();
    let pages_id = doc.catalog().unwrap().get(b"Pages").unwrap().as_reference().unwrap();
    let inherited = doc.get_dictionary(pages_id).unwrap().get(b"Resources").unwrap().as_reference().unwrap();
    let font = doc.get_dictionary(inherited).unwrap().get(b"Font").unwrap().as_dict().unwrap().get(b"F1").unwrap().clone();
    fonts.set("F1", font);
    resources.set("Font", Object::Dictionary(fonts));
    let content = b"BT /F1 24 Tf 72 700 Td (I1) Tj ET\nq 400 0 0 400 72 200 cm /Im1 Do Q".to_vec();
    let content_id = doc.add_object(Stream::new(Dictionary::new(), content));
    let page = doc.get_dictionary_mut(page_id).unwrap();
    page.set("Resources", Object::Dictionary(resources));
    page.set("Contents", Object::Reference(content_id));
    save(&mut doc)
}

#[test]
fn keeps_bookmarks_and_form_at_every_level() {
    let input = with_outline_and_form();
    for level in LEVELS {
        let out = compress(&input, level).unwrap();
        assert_eq!(out.page_count, 3, "{level:?}");
        assert!(out.warnings.is_empty(), "{level:?}: {:?}", out.warnings);

        let doc = Document::load_mem(&out.bytes).unwrap();
        let catalog = doc.catalog().unwrap();
        assert!(catalog.has(b"AcroForm"), "{level:?}: AcroForm dropped");
        let outlines = catalog.get(b"Outlines").unwrap().as_reference().unwrap();
        let first = doc.get_dictionary(outlines).unwrap().get(b"First").unwrap().as_reference().unwrap();
        let item = doc.get_dictionary(first).unwrap();
        assert_eq!(item.get(b"Title").unwrap().as_str().unwrap(), b"Chapter 1", "{level:?}");
        let dest = item.get(b"Dest").unwrap().as_array().unwrap();
        assert_eq!(dest[0].as_reference().unwrap(), doc.get_pages()[&1], "{level:?}: bookmark lost its page");

        for n in 1..=3 {
            assert!(page_text(&doc, n).contains(&format!("(C{n})")), "{level:?}: page {n} text changed");
        }
    }
}

#[test]
fn refuses_encrypted_input() {
    let mut locked = fixture_doc(1, "L");
    let mut encrypt = Dictionary::new();
    encrypt.set("Filter", Object::Name(b"Standard".to_vec()));
    locked.trailer.set("Encrypt", Object::Dictionary(encrypt));
    let err = compress(&save(&mut locked), Compression::Lossless).unwrap_err();
    assert!(matches!(err, EngineError::Encrypted { .. }), "{err:?}");
}

#[test]
fn refuses_garbage() {
    assert!(matches!(compress(b"not a pdf", Compression::Lossless), Err(EngineError::Parse(_))));
}

#[test]
fn lossy_levels_shrink_large_images() {
    // The fixture inherits MediaBox and Resources from /Pages, which merge never sees.
    let input = with_large_image();
    let lossless = compress(&input, Compression::Lossless).unwrap();
    let normal = compress(&input, Compression::Normal).unwrap();
    let strong = compress(&input, Compression::Strong).unwrap();
    assert!(normal.bytes.len() < lossless.bytes.len(), "{} !< {}", normal.bytes.len(), lossless.bytes.len());
    assert!(strong.bytes.len() < normal.bytes.len(), "{} !< {}", strong.bytes.len(), normal.bytes.len());

    let doc = Document::load_mem(&strong.bytes).unwrap();
    assert!(page_text(&doc, 1).contains("(I1)"));
}

#[test]
fn output_of_an_incrementally_updated_file_reloads() {
    // An incremental update: the original file, then a changed Info object and a second xref
    // section whose trailer has /Prev pointing at the first.
    let mut doc = fixture_doc(1, "U");
    let mut info = Dictionary::new();
    info.set("Title", Object::string_literal("v1"));
    let info_id = doc.add_object(info);
    doc.trailer.set("Info", Object::Reference(info_id));
    let mut bytes = save(&mut doc);
    let prev = {
        let tail = String::from_utf8_lossy(&bytes[bytes.len() - 40..]).into_owned();
        tail.split("startxref").nth(1).unwrap().trim().trim_end_matches("%%EOF").trim().to_string()
    };
    let size = doc.max_id + 1;
    let offset = bytes.len();
    bytes.extend_from_slice(format!("{} 0 obj\n<< /Title (v2) >>\nendobj\n", info_id.0).as_bytes());
    let xref = bytes.len();
    bytes.extend_from_slice(
        format!(
            "xref\n{} 1\n{:010} 00000 n \ntrailer\n<< /Root {} 0 R /Size {size} /Info {} 0 R /Prev {prev} >>\nstartxref\n{xref}\n%%EOF\n",
            info_id.0,
            offset,
            doc.trailer.get(b"Root").unwrap().as_reference().unwrap().0,
            info_id.0,
        )
        .as_bytes(),
    );
    assert!(Document::load_mem(&bytes).unwrap().trailer.has(b"Prev"), "fixture must be incremental");

    for level in LEVELS {
        let out = compress(&bytes, level).unwrap();
        let doc = Document::load_mem(&out.bytes).unwrap_or_else(|e| panic!("{level:?}: output does not reload: {e}"));
        assert!(!doc.trailer.has(b"Prev"), "{level:?}");
        let info = doc.trailer.get(b"Info").unwrap().as_reference().unwrap();
        assert_eq!(doc.get_dictionary(info).unwrap().get(b"Title").unwrap().as_str().unwrap(), b"v2");
    }
}

