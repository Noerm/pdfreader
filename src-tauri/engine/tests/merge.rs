mod common;

use common::{fixture, fixture_doc, page_text, save};
use lopdf::{Dictionary, Document, Object, ObjectId};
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
