"""Turning an uploaded file into text chunks. Pure functions: no database, no network."""

import re
from pathlib import Path

from docx import Document as DocxDocument
from docx.table import Table
from langchain_core.documents import Document
from langchain_text_splitters import RecursiveCharacterTextSplitter
from pypdf import PdfReader
from pypdf.errors import PyPdfError

from app.utils.errors import IngestionError

SUPPORTED_TYPES = ("pdf", "docx", "txt")

_HORIZONTAL_SPACE = re.compile(r"[ \t\xa0]+")
_BLANK_LINES = re.compile(r"\n{3,}")


def clean_text(text: str) -> str:
    """Normalises whitespace and removes NUL bytes (which PostgreSQL text cannot store)."""
    text = text.replace("\x00", "").replace("\r\n", "\n").replace("\r", "\n")
    text = _HORIZONTAL_SPACE.sub(" ", text)
    text = "\n".join(line.strip() for line in text.split("\n"))
    return _BLANK_LINES.sub("\n\n", text).strip()


def _load_pdf(path: Path) -> list[Document]:
    try:
        reader = PdfReader(str(path))
        if reader.is_encrypted:
            raise IngestionError("The PDF is password protected and cannot be read.")
        pages = [(number, page.extract_text() or "") for number, page in enumerate(reader.pages, start=1)]
    except PyPdfError as exc:
        raise IngestionError("The PDF could not be read. It may be corrupted.") from exc

    # One Document per page, so every chunk can cite the page it came from.
    return [Document(page_content=text, metadata={"page": number}) for number, text in pages if text.strip()]


def _load_docx(path: Path) -> list[Document]:
    try:
        document = DocxDocument(str(path))
    except Exception as exc:  # python-docx raises several unrelated error types for bad files
        raise IngestionError("The DOCX file could not be read. It may be corrupted.") from exc

    blocks: list[str] = []
    for block in document.iter_inner_content():  # paragraphs and tables, in document order
        if isinstance(block, Table):
            for row in block.rows:
                cells = [cell.text.strip() for cell in row.cells]
                if any(cells):
                    blocks.append(" | ".join(cells))
        elif block.text.strip():
            blocks.append(block.text)
    return [Document(page_content="\n\n".join(blocks), metadata={"page": None})]


def _load_txt(path: Path) -> list[Document]:
    raw = path.read_bytes()
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return [Document(page_content=raw.decode(encoding), metadata={"page": None})]
        except UnicodeDecodeError:
            continue
    return [Document(page_content=raw.decode("latin-1"), metadata={"page": None})]


_LOADERS = {"pdf": _load_pdf, "docx": _load_docx, "txt": _load_txt}


def load_document(path: Path, document_type: str) -> list[Document]:
    """Extracts text as one Document per page (PDF) or one for the whole file (DOCX, TXT)."""
    loader = _LOADERS.get(document_type)
    if loader is None:
        raise IngestionError(f"Unsupported document type: {document_type}.")
    if not path.is_file():
        raise IngestionError("The uploaded file is no longer available on the server.")

    sections = [
        Document(page_content=cleaned, metadata=section.metadata)
        for section in loader(path)
        if (cleaned := clean_text(section.page_content))
    ]
    if not sections:
        raise IngestionError(
            "No readable text was found in the document. Scanned or image-only files are not supported."
        )
    return sections


def split_documents(
    sections: list[Document],
    *,
    chunk_size: int,
    chunk_overlap: int,
    base_metadata: dict | None = None,
) -> list[Document]:
    """Splits text into overlapping chunks, preferring paragraph and sentence boundaries.

    Each chunk's metadata is `base_metadata` + the section's `page` + a `chunk_index`
    that counts across the whole document.
    """
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=chunk_size,
        chunk_overlap=min(chunk_overlap, chunk_size // 2),
        separators=["\n\n", "\n", ". ", " ", ""],
        keep_separator="end",
    )
    chunks: list[Document] = []
    for section in sections:
        for text in splitter.split_text(section.page_content):
            if not text.strip():
                continue
            chunks.append(
                Document(
                    page_content=text.strip(),
                    metadata={**(base_metadata or {}), **section.metadata, "chunk_index": len(chunks)},
                )
            )
    return chunks


def load_and_split(
    path: Path,
    document_type: str,
    *,
    chunk_size: int,
    chunk_overlap: int,
    base_metadata: dict | None = None,
) -> list[Document]:
    sections = load_document(path, document_type)
    return split_documents(
        sections, chunk_size=chunk_size, chunk_overlap=chunk_overlap, base_metadata=base_metadata
    )
