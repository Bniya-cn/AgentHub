import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync,createReadStream,createWriteStream,mkdirSync,mkdtempSync,renameSync,rmSync,chmodSync} from 'node:fs'
import {pipeline} from 'node:stream/promises'
import {join} from 'node:path'
import {windows} from './platform.mjs'

const targets={
 'darwin-arm64':['aarch64-apple-darwin','/4rFPacshtHKmpRinmg62hWbwsz0B6Wyg9obRGdqMxrRzMMIGIgaqudqZ7mJQY2GbOa7dG251WDX8Lwq1zGEow=='],
 'win32-x64':['x86_64-pc-windows-msvc','g/Z110M+NO7JN0xbQlGmR5WnTWIDSmzReURfSeJ6T7SW96DLQfvYF4GWL8Bh6asHrnAIlUYHugz44W9AFswIfg==']
}
const target=process.platform+'-'+process.arch
const run=promisify(execFile)
export const installSupported=Object.hasOwn(targets,target)
export async function installCodex(root,signal,progress){
 if(!installSupported)throw Error('当前系统需手动选择已安装的 Codex。')
 const [vendor,expected]=targets[target]
 const dir=join(root,'tools'),name=windows?'codex.exe':'codex'
 mkdirSync(dir,{recursive:true,mode:0o700})
 const tmp=mkdtempSync(join(dir,'install-')),cache=join(dir,'codex-0.177.3-'+target+'.tgz')
 const archive=join(tmp,'download.tgz')
 try{
  if(existsSync(cache))renameSync(cache,archive)
  else{
   const response=await fetch('https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-'+target+'.tgz',{redirect:'error',signal})
   if(!response.ok)throw Error('下载失败，请检查网络后重试。')
   let size=0,prev=-1
   await pipeline(response.body,async function*(chunks){
    for await(const chunk of chunks){
     size+=chunk.length
     if(size>512*1024*1024)throw Error('安装包大小异常。')
     const mb=Math.floor(size/1048576)
     if(mb!==prev){prev=mb;progress('已下载 '+mb+' MB')}
     yield chunk
    }
   },createWriteStream(archive,{flags:'wx'}),{signal})
  }
  progress('正在验证安装包')
  const hash=createHash('sha512')
  for await(const chunk of createReadStream(archive))hash.update(chunk)
  if(hash.digest('base64')!==expected)throw Error('安装包校验未通过，已丢弃。请重新下载。')
  renameSync(archive,cache)
  const member='package/vendor/'+vendor+'/bin/'+name
  const tar=windows?join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe'):'/usr/bin/tar'
  await run(tar,['-xzf',cache,'-C',tmp,member],{windowsHide:true,signal,timeout:90000})
  const bin=join(tmp,member)
  if(!windows)chmodSync(bin,0o700)
  const {stdout}=await run(bin,['--version'],{windowsHide:true,signal,timeout:20000})
  if(!stdout.includes('0.177.3'))throw Error('版本验证失败，未切换工具。')
  const dest=join(dir,'codex-0.177.3',name)
  mkdirSync(join(dir,'codex-0.177.3'),{recursive:true})
  renameSync(bin,dest)
  return dest
 }finally{rmSync(tmp,{recursive:true,force:true})}
}
