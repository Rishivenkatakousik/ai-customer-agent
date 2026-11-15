from fastapi import APIRouter, BackgroundTasks, Depends, status

from app.api.deps import ServicesDep, require_service_token
from app.api.schemas import (
    AskRequest,
    AskResponse,
    Citation,
    IngestAccepted,
    IngestRequest,
    SearchHit,
    SearchRequest,
    SearchResponse,
)
from app.rag.qa import answer_question

router = APIRouter(tags=["knowledge"], dependencies=[Depends(require_service_token)])


@router.post("/ingest", response_model=IngestAccepted, status_code=status.HTTP_202_ACCEPTED)
async def ingest(body: IngestRequest, background: BackgroundTasks, services: ServicesDep) -> IngestAccepted:
    """Starts processing an uploaded document and returns immediately.

    Only the id is accepted: the file location and type are read from the backend,
    so a caller cannot point ingestion at an arbitrary path. Progress and the final
    result are reported to the backend (processing -> ready | failed).
    """
    background.add_task(services.ingestion.ingest, str(body.document_id))
    return IngestAccepted(document_id=body.document_id)


@router.post("/knowledge/search", response_model=SearchResponse)
async def search(body: SearchRequest, services: ServicesDep) -> SearchResponse:
    """Raw retrieval, for checking what the knowledge base returns for a query."""
    documents = await services.retriever.ainvoke(body.query, k=body.k)
    return SearchResponse(
        query=body.query,
        min_score=services.settings.rag_min_score,
        results=[
            SearchHit(
                document_id=str(doc.metadata.get("document_id", "")),
                filename=str(doc.metadata.get("filename", "document")),
                page=doc.metadata.get("page"),
                chunk_index=doc.metadata.get("chunk_index"),
                score=float(doc.metadata.get("score", 0.0)),
                content=doc.page_content,
            )
            for doc in documents
        ],
    )


@router.post("/knowledge/ask", response_model=AskResponse)
async def ask(body: AskRequest, services: ServicesDep) -> AskResponse:
    """Answers a question from the knowledge base only, with citations."""
    result = await answer_question(body.question, retriever=services.retriever, llm=services.chat_model)
    return AskResponse(
        answer=result.answer,
        grounded=result.grounded,
        sources=[
            Citation(
                index=source.index,
                document_id=source.document_id,
                filename=source.filename,
                page=source.page,
                chunk_index=source.chunk_index,
            )
            for source in result.sources
        ],
    )
