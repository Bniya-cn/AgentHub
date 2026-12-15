import {statSync,accessSync,constants} from 'node:fs'
import {homedir} from 'node:os'
import {join,win32} from 'node:path'
import {execFileSync} from 'node:child_process'

export const windows=process.platform==='win32'
const system32=win32.join(process.env.SystemRoot||'C:\\Windows','System32')
function isFile(path){
  try{
    if(!statSync(path,{throwIfNoEntry:false})?.isFile())return false
    if(!windows)accessSync(path,constants.X_OK)
    return true
  }catch{return false}
}

export function resolveWindows(name,env=process.env,home=homedir(),exists=isFile){
  const paths=[
    win32.join(home,'.local','bin'),win32.join(home,'.grok','bin'),win32.join(home,'.volta','bin'),
    ...(env.Path||env.PATH||'').split(';').map(dir=>dir.trim().replace(/^"|"$/g,'')),
    env.APPDATA&&win32.join(env.APPDATA,'npm'),
    env.LOCALAPPDATA&&win32.join(env.LOCALAPPDATA,'pnpm')
  ]
  for(const dir of new Set(paths)){
    if(!dir||!/^[a-z]:[\\/]/i.test(dir))continue
    for(const suffix of ['.exe','.cmd','.bat']){
      const file=win32.join(dir,name+suffix)
      if(exists(file))return file
    }
  }
}

export function executable(agent){
  const name=({cursor:'cursor-agent',antigravity:'agy'})[agent]||agent
  if(windows)return resolveWindows(name)
  const extra=[
    join(homedir(),'.local','bin'),join(homedir(),'.grok','bin'),
    join(homedir(),'.volta','bin'),join(homedir(),'.npm-global','bin'),
    ...(process.env.PATH||'').split(':'),
    join(process.execPath,'..'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(homedir(),'Library','pnpm'),
    join(homedir(),'.local','share','pnpm')
  ]
  return [...new Set(extra)].filter(dir=>dir&&dir.startsWith('/')).map(dir=>join(dir,name)).find(isFile)
}

export function windowsCommand(file,args){
  if(!/\.(cmd|bat)$/i.test(file))return {file,args}
  // Only fixed CLI options and session identifiers go through cmd. Prompts use stdin.
  if(!/^[a-z]:\\/i.test(file)||/["%\r\n]/.test(file)||args.some(arg=>/[&|<>^%!\r\n]/.test(arg)))throw Error('不支持的 Windows 命令参数')
  const quoted=args.map(arg=>'"'+arg.replaceAll('"','\\"')+'"')
  return {file:win32.join(system32,'cmd.exe'),args:['/d','/v:off','/s','/c','""'+file+'" '+quoted.join(' ')+'"'],windowsVerbatimArguments:true}
}

export function stopProcess(child){
  if(!child.pid||child.exitCode!==null||child.signalCode)return
  if(windows){
    try{
      execFileSync(win32.join(system32,'taskkill.exe'),['/pid',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:4000})
    }catch{child.kill()}
    return
  }
  try{process.kill(-child.pid,'SIGTERM')}catch{}
  setTimeout(()=>{
    if(child.exitCode===null&&!child.signalCode)try{process.kill(-child.pid,'SIGKILL')}catch{}
  },2400).unref()
}
