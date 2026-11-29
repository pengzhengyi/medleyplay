"""The error a file operation raises when another process holds the file."""


class FileBusyError(PermissionError):
    """Another process holds the file, so it can't be replaced or removed yet.

    Only Windows raises it: there a file open without delete sharing can't be
    removed, and antivirus or the search indexer hold files briefly.
    """
