import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolveWindows,windowsCommand} from '../platform.mjs'
import {relativeFile} from '../refs.mjs'

test('Windows CLI 查找忽略相对路径并识别用户目录和 npm 安装',()=>{
 const env={Path:';.;relative;C:\\Tools;D:\\工具 目录',APPDATA:'C:\\Users\\Amy\\AppData\\Roaming'}
 const files=new Set(['codex.exe','C:\\Tools\\codex.cmd','D:\\工具 目录\\agy.exe','C:\\Users\\Amy\\.local\\bin\\claude.exe'])
 const lookup=name=>resolveWindows(name,env,'C:\\Users\\Amy',file=>files.has(file))
 assert.equal(lookup('codex'),'C:\\Tools\\codex.cmd')
 assert.equal(lookup('agy'),'D:\\工具 目录\\agy.exe')
 assert.equal(lookup('claude'),'C:\\Users\\Amy\\.local\\bin\\claude.exe')
 assert.equal(lookup('cursor-agent'),undefined)
})
test('Windows 命令保留空参数和带引号 JSON，拒绝动态 shell 元字符',()=>{
 const exe='D:\\Program Files\\claude.exe'
 assert.deepEqual(windowsCommand(exe,['--tools','']),{file:exe,args:['--tools','']})
 const command=windowsCommand('C:\\My Apps\\agy.cmd',['--settings','{"deny":["command(*)"]}','--tools',''])
 assert.match(command.file,/cmd\.exe$/i)
 assert.ok(command.args.at(-1).includes('""'))
 assert.throws(()=>windowsCommand('C:\\bin\\codex.cmd',['--resume','bad & echo xyz']))
})
test('Windows 索引输出浏览器可选且不含盘符的相对路径',()=>{
 assert.equal(relativeFile('packages\\ui\\中文 名称.ts'),'packages/ui/中文 名称.ts')
})
