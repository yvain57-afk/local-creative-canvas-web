import { execFileSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const ignored = new Set(['.git','node_modules','dist','.cache','canvas','output','deliverables','.playwright-cli'])
const patterns = [
  ['OpenAI credential', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g],
  ['GitHub credential', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{35,})/g],
  ['Cloud credential', /\b(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[0-9A-Za-z-]{20,})/g],
  ['Private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
  ['Private machine path', /\/Users\/(?!example\/|private(?:-owner)?\/)[A-Za-z0-9._-]+\//g],
]
export function inspectSource(text) {
  const findings=[]
  for (const [kind,pattern] of patterns) for (const match of text.matchAll(pattern)) {
    // Clearly named synthetic fixture keys are intentionally checked into tests.
    if (kind==='OpenAI credential' && /^sk-(?:test|fixture|example|dummy|fake|not-a-real)(?:-|_)/.test(match[0])) continue
    findings.push({kind,line:text.slice(0,match.index).split('\n').length})
  }
  return findings
}
async function files(dir) {
  const result=[]
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    if (ignored.has(entry.name)) continue
    const path=resolve(dir,entry.name),name=relative(root,path)
    if (entry.isSymbolicLink()) throw new Error(`Refusing symbolic link: ${name}`)
    if (entry.isDirectory()) result.push(...await files(path))
    else if (entry.isFile()) result.push(path)
  }
  return result
}
export async function auditSource() {
  const findings=[];let count=0
  let tracked
  try { tracked=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).split('\0').filter(Boolean) } catch { tracked=[] }
  for (const file of await files(root)) {
    const name=relative(root,file)
    if (name.startsWith('assets/widget/')) continue
    if (/^\.env(?:\.|$)/.test(name)&&name!=='.env.example') { findings.push({file:name,kind:'Environment file',line:1});continue }
    const text=(await readFile(file)).toString('utf8');count++
    findings.push(...inspectSource(text).map(f=>({file:name,...f})))
  }
  for (const name of tracked) if (/^(?:canvas|output|deliverables|\.cache|node_modules|dist)\/|(?:^|\/)\.env(?:\.|$)|\.(?:pem|key|p12|pfx|log|pid)$/.test(name)) findings.push({file:name,kind:'Tracked private/runtime file',line:1})
  if (process.argv.includes('--history')) {
    const commits=execFileSync('git',['rev-list','--all'],{cwd:root,encoding:'utf8'}).trim().split('\n').filter(Boolean)
    for(const commit of commits) {
      const names=execFileSync('git',['ls-tree','-r','--name-only','-z',commit],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean)
      for(const name of names) {
        const text=execFileSync('git',['show',`${commit}:${name}`],{cwd:root,maxBuffer:20*1024*1024}).toString('utf8')
        findings.push(...inspectSource(text).map(f=>({file:name,commit:commit.slice(0,12),...f})))
      }
    }
  }
  // Never print matching credential values, including in errors.
  return {ok:!findings.length,files:count,findings}
}
if (process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {const report=await auditSource();console.log(JSON.stringify(report,null,2));if(!report.ok)process.exitCode=1}
  catch(error){console.error('Source audit failed; no credentials were printed. '+error.message.replace(/sk-[\w-]+/g,'[REDACTED]'));process.exitCode=1}
}
