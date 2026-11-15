import hashlib
import hmac


def tokens_match(provided: str | None, expected: str) -> bool:
    """Constant-time comparison. Digests are compared so the input length does not leak either."""
    if not provided:
        return False
    return hmac.compare_digest(
        hashlib.sha256(provided.encode()).digest(),
        hashlib.sha256(expected.encode()).digest(),
    )
