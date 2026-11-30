//! Size reduction for merged documents.

use lopdf::{Document, Object};

/// Lossless size reduction: drops page thumbnails and `/PieceInfo`, prunes unreferenced
/// objects, then Flate-encodes every stream that isn't already filtered.
pub(crate) fn lossless(doc: &mut Document) {
    let page_ids: Vec<_> = doc.get_pages().values().copied().collect();
    for id in page_ids {
        if let Some(Object::Dictionary(page)) = doc.objects.get_mut(&id) {
            page.remove(b"Thumb");
            page.remove(b"PieceInfo");
        }
    }
    doc.prune_objects();
    doc.compress();
}
