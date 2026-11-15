import pytest
from langchain_core.documents import Document

from app.rag.ingestion import clean_text, load_and_split, load_document, split_documents
from app.utils.errors import IngestionError
from tests.conftest import SEED_DOCS


def test_clean_text_normalises_whitespace_and_strips_nul_bytes():
    raw = "Refunds\x00  are\taccepted\xa0within 30 days.\r\n\r\n\n\n  Second   paragraph.  \n"
    assert clean_text(raw) == "Refunds are accepted within 30 days.\n\nSecond paragraph."


class TestLoadDocument:
    def test_pdf_is_loaded_page_by_page(self):
        pages = load_document(SEED_DOCS / "refund-policy.pdf", "pdf")
        assert [page.metadata["page"] for page in pages] == [1, 2]
        assert "within 30 days" in pages[0].page_content
        assert "Gift cards" in pages[1].page_content

    def test_docx_keeps_paragraphs_and_table_rows_in_order(self):
        (document,) = load_document(SEED_DOCS / "shipping-policy.docx", "docx")
        text = document.page_content
        assert "Standard | 3 to 5 business days | 4.99 USD, free on orders over 50 USD" in text
        assert (
            text.index("Shipping options and costs")
            < text.index("Standard |")
            < text.index("Processing time")
        )
        assert document.metadata["page"] is None

    def test_txt(self):
        (document,) = load_document(SEED_DOCS / "cancellation-policy.txt", "txt")
        assert "within 48 hours" in document.page_content

    def test_txt_in_a_legacy_encoding_is_still_read(self, tmp_path):
        path = tmp_path / "legacy.txt"
        path.write_bytes("Café returns cost 5€".encode("cp1252"))
        (document,) = load_document(path, "txt")
        assert document.page_content == "Café returns cost 5€"

    @pytest.mark.parametrize(
        ("name", "content", "kind", "message"),
        [
            ("empty.txt", b"", "txt", "No readable text"),
            ("blank.txt", b" \n\t\n ", "txt", "No readable text"),
            ("broken.pdf", b"%PDF-1.7 this is not really a pdf", "pdf", "could not be read"),
            ("broken.docx", b"PK\x03\x04 not really a zip", "docx", "could not be read"),
            ("notes.md", b"# hello", "md", "Unsupported document type"),
        ],
    )
    def test_unreadable_files_raise_an_admin_friendly_error(self, tmp_path, name, content, kind, message):
        path = tmp_path / name
        path.write_bytes(content)
        with pytest.raises(IngestionError, match=message):
            load_document(path, kind)

    def test_missing_file(self, tmp_path):
        with pytest.raises(IngestionError, match="no longer available"):
            load_document(tmp_path / "gone.txt", "txt")


class TestSplitDocuments:
    def test_chunks_respect_the_size_limit_and_carry_citation_metadata(self):
        chunks = load_and_split(
            SEED_DOCS / "refund-policy.pdf",
            "pdf",
            chunk_size=400,
            chunk_overlap=60,
            base_metadata={"filename": "refund-policy.pdf"},
        )
        assert len(chunks) > 4
        assert all(0 < len(chunk.page_content) <= 400 for chunk in chunks)
        assert [chunk.metadata["chunk_index"] for chunk in chunks] == list(range(len(chunks)))
        assert {chunk.metadata["filename"] for chunk in chunks} == {"refund-policy.pdf"}
        # Page numbers never go backwards, and both pages are represented.
        pages = [chunk.metadata["page"] for chunk in chunks]
        assert pages == sorted(pages)
        assert set(pages) == {1, 2}

    def test_no_text_is_lost(self):
        text = " ".join(f"Sentence number {n} talks about topic {n}." for n in range(200))
        chunks = split_documents(
            [Document(page_content=text, metadata={"page": None})], chunk_size=300, chunk_overlap=50
        )
        for n in range(200):
            assert any(f"Sentence number {n} talks" in chunk.page_content for chunk in chunks)

    def test_short_document_is_one_chunk(self):
        chunks = split_documents(
            [Document(page_content="Short policy.", metadata={"page": 3})], chunk_size=800, chunk_overlap=120
        )
        assert [(c.page_content, c.metadata) for c in chunks] == [
            ("Short policy.", {"page": 3, "chunk_index": 0})
        ]
