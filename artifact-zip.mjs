import {deflateRawSync,inflateRawSync} from 'node:zlib'

// Precompute IEEE 802.3 CRC-32 lookup table for deterministic ZIP archiving.
const CRC_TABLE=new Uint32Array(256)
for(let i=0;i<256;i++){
  let c=i
  for(let k=0;k<8;k++){
    c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1)
  }
  CRC_TABLE[i]=c>>>0
}

export function crc32(buffer){
  let crc=0xFFFFFFFF
  for(let i=0;i<buffer.length;i++){
    crc=(crc>>>8)^CRC_TABLE[(crc^buffer[i])&0xFF]
  }
  return (crc^0xFFFFFFFF)>>>0
}

// Fixed DOS timestamp (2026-01-01 00:00:00) keeps generated archives deterministic.
const DOS_TIME=0
const DOS_DATE=((2026-1980)<<9)|(1<<5)|1
const UTF8_FLAG=0x0800

function validateEntryName(name){
  if(typeof name!=='string'||!name||name.startsWith('/')||name.includes('\\')||name.includes('\0')){
    throw Error('ZIP 内部条目名称无效。')
  }
  const parts=name.split('/')
  if(parts.some(p=>!p||p==='.'||p==='..')){
    throw Error('ZIP 内部条目包含越界路径。')
  }
  return name
}

// Build a standards-compliant ZIP archive using only Node built-in zlib.
export function createZip(entries){
  if(!Array.isArray(entries)||!entries.length){
    throw Error('ZIP 归档至少需要 1 个文件条目。')
  }
  const localChunks=[]
  const centralRecords=[]
  let offset=0

  for(const item of entries){
    const name=validateEntryName(item?.name)
    const nameBuf=Buffer.from(name,'utf8')
    const raw=Buffer.isBuffer(item.data)?item.data:Buffer.from(String(item.data??''),'utf8')
    const checksum=crc32(raw)
    const deflated=deflateRawSync(raw,{level:6})
    const useDeflate=deflated.length<raw.length
    const method=useDeflate?8:0
    const body=useDeflate?deflated:raw

    const lfh=Buffer.alloc(30)
    lfh.writeUInt32LE(0x04034b50,0)
    lfh.writeUInt16LE(20,4)
    lfh.writeUInt16LE(UTF8_FLAG,6)
    lfh.writeUInt16LE(method,8)
    lfh.writeUInt16LE(DOS_TIME,10)
    lfh.writeUInt16LE(DOS_DATE,12)
    lfh.writeUInt32LE(checksum,14)
    lfh.writeUInt32LE(body.length,18)
    lfh.writeUInt32LE(raw.length,22)
    lfh.writeUInt16LE(nameBuf.length,26)
    lfh.writeUInt16LE(0,28)

    localChunks.push(lfh,nameBuf,body)
    centralRecords.push({
      nameBuf,
      method,
      checksum,
      compSize:body.length,
      uncompSize:raw.length,
      offset
    })
    offset+=30+nameBuf.length+body.length
  }

  const cdOffset=offset
  const cdChunks=[]
  let cdSize=0
  for(const rec of centralRecords){
    const cdh=Buffer.alloc(46)
    cdh.writeUInt32LE(0x02014b50,0)
    cdh.writeUInt16LE(20,4)
    cdh.writeUInt16LE(20,6)
    cdh.writeUInt16LE(UTF8_FLAG,8)
    cdh.writeUInt16LE(rec.method,10)
    cdh.writeUInt16LE(DOS_TIME,12)
    cdh.writeUInt16LE(DOS_DATE,14)
    cdh.writeUInt32LE(rec.checksum,16)
    cdh.writeUInt32LE(rec.compSize,20)
    cdh.writeUInt32LE(rec.uncompSize,24)
    cdh.writeUInt16LE(rec.nameBuf.length,28)
    cdh.writeUInt16LE(0,30)
    cdh.writeUInt16LE(0,32)
    cdh.writeUInt16LE(0,34)
    cdh.writeUInt16LE(0,36)
    cdh.writeUInt32LE(0,38)
    cdh.writeUInt32LE(rec.offset,42)
    cdChunks.push(cdh,rec.nameBuf)
    cdSize+=46+rec.nameBuf.length
  }

  const eocd=Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50,0)
  eocd.writeUInt16LE(0,4)
  eocd.writeUInt16LE(0,6)
  eocd.writeUInt16LE(centralRecords.length,8)
  eocd.writeUInt16LE(centralRecords.length,10)
  eocd.writeUInt32LE(cdSize,12)
  eocd.writeUInt32LE(cdOffset,16)
  eocd.writeUInt16LE(0,20)

  return Buffer.concat([...localChunks,...cdChunks,eocd])
}

// Parse and CRC-verify ZIP archive entries into a Map<name, Buffer>.
export function readZip(buffer){
  if(!Buffer.isBuffer(buffer)||buffer.length<22){
    throw Error('无效的 ZIP 归档数据。')
  }
  let eocd=-1
  const minPos=Math.max(0,buffer.length-65557)
  for(let pos=buffer.length-22;pos>=minPos;pos--){
    if(buffer.readUInt32LE(pos)===0x06054b50){
      eocd=pos
      break
    }
  }
  if(eocd<0)throw Error('找不到 ZIP 中央目录结束标记。')

  const totalEntries=buffer.readUInt16LE(eocd+10)
  const cdSize=buffer.readUInt32LE(eocd+12)
  const cdOffset=buffer.readUInt32LE(eocd+16)
  if(cdOffset+cdSize>eocd)throw Error('ZIP 中央目录边界无效。')

  const out=new Map()
  let cursor=cdOffset
  for(let i=0;i<totalEntries;i++){
    if(cursor+46>eocd||buffer.readUInt32LE(cursor)!==0x02014b50){
      throw Error('ZIP 中央目录记录损坏。')
    }
    const method=buffer.readUInt16LE(cursor+10)
    const expectedCrc=buffer.readUInt32LE(cursor+16)
    const compSize=buffer.readUInt32LE(cursor+20)
    const uncompSize=buffer.readUInt32LE(cursor+24)
    const nameLen=buffer.readUInt16LE(cursor+28)
    const extraLen=buffer.readUInt16LE(cursor+30)
    const commentLen=buffer.readUInt16LE(cursor+32)
    const localOffset=buffer.readUInt32LE(cursor+42)
    const name=buffer.subarray(cursor+46,cursor+46+nameLen).toString('utf8')
    cursor+=46+nameLen+extraLen+commentLen

    if(localOffset+30>buffer.length||buffer.readUInt32LE(localOffset)!==0x04034b50){
      throw Error('ZIP 本地文件头损坏。')
    }
    const lfhNameLen=buffer.readUInt16LE(localOffset+26)
    const lfhExtraLen=buffer.readUInt16LE(localOffset+28)
    const dataStart=localOffset+30+lfhNameLen+lfhExtraLen
    const dataEnd=dataStart+compSize
    if(dataEnd>buffer.length)throw Error('ZIP 条目数据越界。')

    const slice=buffer.subarray(dataStart,dataEnd)
    let raw
    if(method===0)raw=Buffer.from(slice)
    else if(method===8)raw=inflateRawSync(slice)
    else throw Error('不支持的 ZIP 压缩方式：'+method)

    if(raw.length!==uncompSize)throw Error('ZIP 条目解压长度校验失败。')
    if(crc32(raw)!==expectedCrc)throw Error('ZIP 条目 CRC32 校验失败。')
    out.set(name,raw)
  }
  return out
}
