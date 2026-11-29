"""The error every system's lock raises when another holder has the lock."""


class LockBusyError(Exception):
    """Another process holds the lock, and the caller chose not to wait."""
