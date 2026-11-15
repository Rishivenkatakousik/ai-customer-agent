from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from app.config import Settings


async def create_postgres_checkpointer(settings: Settings) -> tuple[AsyncPostgresSaver, AsyncConnectionPool]:
    """LangGraph's checkpoint store, in the `langgraph` schema of our database.

    After every step of a turn the agent's state is saved here under the conversation
    id. That is what lets a turn pause for the customer's approval and pick up again
    later, even after this service has restarted.

    Returns the saver and its pool (the caller closes the pool on shutdown).
    """
    pool = AsyncConnectionPool(
        conninfo=settings.ai_database_url,
        min_size=1,
        max_size=settings.db_pool_max_size,
        open=False,
        timeout=10,
        name="langgraph",
        # The saver needs autocommit (it builds indexes concurrently) and dict rows.
        # search_path is set explicitly so its tables land in `langgraph`, not `public`
        # (where this role may not create anything).
        kwargs={
            "autocommit": True,
            "prepare_threshold": 0,
            "row_factory": dict_row,
            "options": "-c search_path=langgraph,public",
        },
    )
    await pool.open(wait=True, timeout=10)
    try:
        saver = AsyncPostgresSaver(pool)
        await saver.setup()  # creates or migrates its tables; safe to run on every start
    except BaseException:
        await pool.close()
        raise
    return saver, pool
