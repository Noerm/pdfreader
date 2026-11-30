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
