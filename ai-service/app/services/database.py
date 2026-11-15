from pgvector.psycopg import register_vector_async
from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool

from app.config import Settings


async def _configure(conn: AsyncConnection) -> None:
    # Teaches psycopg the pgvector type. The lookup opens a transaction, which must
    # be closed before the pool will accept the connection.
    await register_vector_async(conn)
    await conn.commit()


def create_pool(settings: Settings) -> AsyncConnectionPool:
    """Connection pool for the restricted `ai_service` role. Call `await pool.open()` before use."""
    return AsyncConnectionPool(
        conninfo=settings.ai_database_url,
        min_size=1,
        max_size=settings.db_pool_max_size,
        configure=_configure,
        open=False,
        timeout=10,
        name="ai-service",
    )
