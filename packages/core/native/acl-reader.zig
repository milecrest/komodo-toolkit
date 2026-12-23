// Linux POSIX ACL evidence. Never read file contents or modify attributes.
// Only ENODATA establishes absence. Unsupported filesystems and errors fail closed.
const std = @import("std");
const linux = std.os.linux;

fn check(path: [*:0]const u8, name: [*:0]const u8) u8 {
    var buf: [1]u8 = undefined;
    const rc = linux.lgetxattr(path, name, &buf, 0);
    return switch (linux.E.init(rc)) {
        .NODATA => 0,
        .SUCCESS => 1,
        else => 2,
    };
}

pub fn main() u8 {
    const args = std.os.argv;
    if (args.len != 3 or args[1][0] != '/') return 2;
    const kind = std.mem.span(args[2]);
    const dir = std.mem.eql(u8, kind, "d");
    if (!dir and !std.mem.eql(u8, kind, "f")) return 2;
    const access = check(args[1], "system.posix_acl_access");
    if (access != 0 or !dir) return access;
    return check(args[1], "system.posix_acl_default");
}
