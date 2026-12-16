"""Real Linux PTY fixture, modelling v2.3.4's single-line command wrapper.
Not a Periphery or Core transport implementation; no networking or credentials.
"""
import json, os, pty, select, shlex, signal, sys, time

request = json.load(sys.stdin)
init = request['init']
command = request['command']
start = '__FIXTURE_START__'
finish = '__FIXTURE_END__'
wire = f"printf '\\n{start}\\n\\n'; {command}; rc=$?; printf '\\n__KOMODO_EXIT_CODE__:%d\\n{finish}\\n' \"$rc\"\n".encode()
pid, fd = pty.fork()
if pid == 0:
    argv = shlex.split(init)
    os.execvp(argv[0], argv)
try:
    # Wait for shell initialization, then use the same single-line PTY input
    # as the native implementation. The test owns its entire child process.
    time.sleep(.15)
    os.set_blocking(fd, False)
    result = b''
    sent = 0
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        rd, wr, _ = select.select([fd], [fd] if sent < len(wire) else [], [], .05)
        if wr:
            try:
                sent += os.write(fd, wire[sent:])
            except BlockingIOError:
                pass
        if rd:
            try:
                result += os.read(fd, 65536)
            except BlockingIOError:
                pass
            if len(result) > 2_000_000:
                raise RuntimeError('PTY fixture output limit')
            if ('\r\n'+finish+'\r\n').encode() in result:
                break
    lines = result.decode('utf-8', errors='strict').splitlines()
    if start not in lines or finish not in lines:
        raise RuntimeError('PTY command did not finish')
    out = lines[lines.index(start)+1:lines.index(finish)]
    code = out.pop().split(':',1)[1]
    print(json.dumps({'lines':out, 'code':code}))
finally:
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    os.waitpid(pid, 0)
    os.close(fd)
