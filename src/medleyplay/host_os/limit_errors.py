"""The error a file size limit raises."""


class FileTooLargeError(Exception):
    """A write went past the file size limit."""
