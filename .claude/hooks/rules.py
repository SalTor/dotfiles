#!/usr/bin/env python3
"""Moved to ~/dotfiles/agent-tools (src/rules), run by its bin/rules.

A session keeps the hook command it started with, and python exits 2 on a missing file, which
would block every call of a session opened before the move. Delete this once those are closed.
"""
import os

RULES = os.path.expanduser("~/dotfiles/agent-tools/bin/rules")
os.execv(RULES, [RULES])
