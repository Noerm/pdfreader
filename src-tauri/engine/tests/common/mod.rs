//! Shared fixtures for the engine's integration tests.
#![allow(dead_code)]

use lopdf::{Dictionary, Document, Object, Stream};

/// Builds an n-page Letter PDF whose MediaBox and Resources are inherited from `/Pages`,
/// with each page showing the text `(<tag><n>)` in font `/F1`.
pub fn fixture(pages: u32, tag: &str) -> Vec<u8> {
    let mut out = Vec::new();
    fixture_doc(pages, tag).save_to(&mut out).unwrap();
    out
}

/// The unsaved document behind [`fixture`], for tests that tweak its catalog or trailer.
pub fn fixture_doc(pages: u32, tag: &str) -> Document {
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
        let content = format!("BT /F1 24 Tf 72 700 Td ({tag}{i}) Tj ET").into_bytes();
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
    doc
}

pub fn save(doc: &mut Document) -> Vec<u8> {
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

/// Decoded content of the page at 1-based `position`.
pub fn page_text(doc: &Document, position: u32) -> String {
    let id = doc.get_pages()[&position];
    String::from_utf8_lossy(&doc.get_page_content(id).unwrap()).into_owned()
}
