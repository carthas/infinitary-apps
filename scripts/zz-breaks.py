import subprocess,os,re,sys
os.chdir(sys.argv[1])
A='src/core/orchestrator/starts.anyway.integration.test.ts'
S='src/core/orchestrator/starts.ts'; H='src/core/orchestrator/hostOps.ts'; P='src/core/placed/automaticPlacement.ts'
opt='options.anyway === true ||'
B=[
 ("whole, unbroken",None,None,None,[A]),
 ("captain's first Start passes",S,opt,'options.anyway === true || this.captainStarts.has(taskId) ||',[A]),
 ("every start passes",S,opt,'true ||',[A]),
 ("the press lasts past its one start",S,opt,'(options.anyway ? ((globalThis as any).kept ??= new Set()).add(taskId) : (globalThis as any).kept)?.has(taskId) ||',[A]),
 ("saved words are ignored",S,'overridePasses(record.delivery, "room-wait", record.delivery?.headSha)','false',[A]),
 ("Start now asks for no named computer",H,'!startQueueWait(tasks, record)?.startNow','!startQueueWait(tasks, record)',[A]),
 ("waits name no computer",P,'if (wait.kind !== "room" || !roomOnly) return wait;','if (wait) return wait;',['src/core/placed/automaticPlacement.test.ts','src/core/placed/automaticPlacementOneTask.test.ts']),
 ("placement ignores Start now",P,'if (!decision.chosen && options.anyway && roomOnly)','if (false)',['src/core/placed/automaticPlacementOneTask.test.ts']),
 ("record offers no Start now",'src/shared/recordBar.ts','task.queueWait?.startNow\n','false\n',['src/shared/recordBar.test.ts','src/shared/taskMoves.test.ts']),
 ("board has no Start now",'src/panels/now/boardMoves.ts','if (room && task','if (false && room && task',['src/panels/now/boardMoves.test.ts']),
]
PE='src/core/routing/placementEngine.ts'; R='src/core/orchestrator/requestedStarts.ts'
ONE=['src/core/placed/automaticPlacementOneTask.test.ts']
B+=[
 ("a relayed start passes",S,opt,'options.anyway === true || (globalThis as any).relayed?.has(taskId) ||',[A]),
 ("hours open after the captain's first Start",P,'candidates = inHours;\n          decision = evaluate(inHours, true);','decision = evaluate(candidates, true);',ONE),
 ("the wait names a computer outside its hours",P,'const { roomOnly } = decision;\n','let { roomOnly } = decision;\n',ONE),
 ("the word goes ahead of a one-task Mac",PE,'ranked.length > 0 ? ranked : oneTask;','ranked.length > 0 ? ranked : input.anyway ? [] : oneTask;',['src/core/routing/placementEngine.anyway.test.ts']),
 ("an override of any hold passes",S,'overridePasses(record.delivery, "room-wait", record.delivery?.headSha)','record.delivery?.override !== undefined',[A]),
]
# The first run showed the breaks before these.
B=[B[0]]+B[-4:]
for name,f,a,b,tests in B:
    if f:
        o=open(f).read(); assert o.count(a)==1,(name,o.count(a)); open(f,'w').write(o.replace(a,b))
    extra=None
    if name=="a relayed start passes":
        extra=(R,'if (asCaptain || options.captainAsked) this.captainStarts.add(record.id);','if (asCaptain || options.captainAsked) this.captainStarts.add(record.id);\n    if (options.captainAsked) ((globalThis as any).relayed ??= new Set()).add(record.id);')
    if name=="the wait names a computer outside its hours":
        extra=(P,'// Asked last, so any computer','roomOnly = decision.roomOnly;\n        // Asked last, so any computer')
    if extra:
        x=open(extra[0]).read(); assert x.count(extra[1])==1,name; open(extra[0],'w').write(x.replace(extra[1],extra[2]))
    r=subprocess.run(['./node_modules/.bin/vitest','run','--retry','0',*tests],capture_output=True,text=True)
    if f:
        if extra: open(extra[0],'w').write(x)
        open(f,'w').write(o)
    out=re.sub(r'\x1b\[[0-9;]*m','',r.stdout+r.stderr)
    print(f'##### {name}: exit {r.returncode}')
    print('\n'.join(l[:260] for l in out.splitlines() if re.search(r' FAIL |×|AssertionError|^\s+Tests |^\s*[+-]\s+"|No test',l))[:3000],flush=True)
