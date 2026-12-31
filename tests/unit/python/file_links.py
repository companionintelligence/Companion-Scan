"""Links to files, which Windows lets an account make only as an administrator or with Developer Mode on."""

ERROR_PRIVILEGE_NOT_HELD = 1314


def link_or_skip(test, link, target):
    """Makes `link` a link to the file `target`, or skips `test` where this account may not make one."""
    try:
        link.symlink_to(target)
    except OSError as error:
        if getattr(error, "winerror", None) != ERROR_PRIVILEGE_NOT_HELD:
            raise
        test.skipTest("Windows lets this account make no links to files (Developer Mode is off)")
