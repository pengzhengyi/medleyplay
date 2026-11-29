"""What differs between the systems the server runs on, behind one interface.

Each public module picks its POSIX or Windows implementation once, at import, so
the rest of the core never checks `sys.platform` for these concerns. This package
imports nothing else of medleyplay.
"""
