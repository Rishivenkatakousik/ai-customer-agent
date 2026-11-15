class ConfigurationError(RuntimeError):
    """The service is missing configuration it needs for this operation (e.g. the OpenAI key)."""


class IngestionError(Exception):
    """A document could not be processed. The message is safe to show to an admin."""
