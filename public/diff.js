// Shared line-diff and unified-diff utilities for both Node backend and browser UI.
// Uses common prefix/suffix trimming, Patience unique-line anchors (O(k log k) LIS),
// bounded LCS DP for small spans, and bounded Myers fallback for repetitive spans.

function lcsRange(a,a0,a1,b,b0,b1,out){
  const m=a1-a0,n=b1-b0
  const cols=n+1,dp=new Int32Array((m+1)*cols)
  for(let i=m-1;i>=0;i--){
    const ai=a[a0+i]
    for(let j=n-1;j>=0;j--){
      dp[i*cols+j]=ai===b[b0+j]?dp[(i+1)*cols+j+1]+1:Math.max(dp[(i+1)*cols+j],dp[i*cols+j+1])
    }
  }
  let i=0,j=0
  while(i<m&&j<n){
    if(a[a0+i]===b[b0+j]){out.push({type:'same',oldNo:a0+i+1,newNo:b0+j+1,text:a[a0+i]});i++;j++}
    else if(dp[(i+1)*cols+j]>=dp[i*cols+j+1]){out.push({type:'del',oldNo:a0+i+1,newNo:null,text:a[a0+i]});i++}
    else{out.push({type:'add',oldNo:null,newNo:b0+j+1,text:b[b0+j]});j++}
  }
  while(i<m){out.push({type:'del',oldNo:a0+i+1,newNo:null,text:a[a0+i]});i++}
  while(j<n){out.push({type:'add',oldNo:null,newNo:b0+j+1,text:b[b0+j]});j++}
}

function patienceAnchors(a,a0,a1,b,b0,b1){
  const posA=new Map(),posB=new Map()
  for(let i=a0;i<a1;i++){
    const s=a[i]
    posA.set(s,posA.has(s)?-1:i)
  }
  for(let j=b0;j<b1;j++){
    const s=b[j]
    posB.set(s,posB.has(s)?-1:j)
  }
  const pairs=[]
  for(let i=a0;i<a1;i++){
    const s=a[i]
    if(posA.get(s)===i){
      const jb=posB.get(s)
      if(jb!==undefined&&jb>=0)pairs.push([i,jb])
    }
  }
  if(!pairs.length)return []
  // Longest increasing subsequence on b-indices via patience piles.
  const tails=[],prev=new Int32Array(pairs.length).fill(-1)
  for(let idx=0;idx<pairs.length;idx++){
    const target=pairs[idx][1]
    let lo=0,hi=tails.length
    while(lo<hi){
      const mid=(lo+hi)>>1
      if(pairs[tails[mid]][1]<target)lo=mid+1
      else hi=mid
    }
    if(lo>0)prev[idx]=tails[lo-1]
    tails[lo]=idx
  }
  const anchors=[]
  for(let cur=tails[tails.length-1];cur!==-1;cur=prev[cur])anchors.push(pairs[cur])
  anchors.reverse()
  return anchors
}

function myersRange(a,a0,a1,b,b0,b1,out,maxD=256){
  const m=a1-a0,n=b1-b0
  if(Math.abs(m-n)>maxD)return false
  const offset=maxD,v=new Int32Array(2*maxD+1),trace=[]
  let foundD=-1
  for(let d=0;d<=maxD;d++){
    for(let k=-d;k<=d;k+=2){
      let x
      if(d===0)x=0
      else if(k===-d||(k!==d&&v[offset+k-1]<v[offset+k+1]))x=v[offset+k+1]
      else x=v[offset+k-1]+1
      let y=x-k
      while(x<m&&y<n&&a[a0+x]===b[b0+y]){x++;y++}
      v[offset+k]=x
      if(x>=m&&y>=n){foundD=d;break}
    }
    trace.push(v.slice(offset-d,offset+d+1))
    if(foundD!==-1)break
  }
  if(foundD===-1)return false
  const rev=[]
  let x=m,y=n
  for(let d=foundD;d>0;d--){
    const prev=trace[d-1],k=x-y
    const prevK=(k===-d||(k!==d&&prev[k-1+d-1]<prev[k+1+d-1]))?k+1:k-1
    const prevX=prev[prevK+d-1],prevY=prevX-prevK
    while(x>prevX&&y>prevY){rev.push({type:'same',oldNo:a0+x,newNo:b0+y,text:a[a0+x-1]});x--;y--}
    if(x===prevX){rev.push({type:'add',oldNo:null,newNo:b0+y,text:b[b0+y-1]});y--}
    else{rev.push({type:'del',oldNo:a0+x,newNo:null,text:a[a0+x-1]});x--}
  }
  while(x>0&&y>0){rev.push({type:'same',oldNo:a0+x,newNo:b0+y,text:a[a0+x-1]});x--;y--}
  for(let i=rev.length-1;i>=0;i--)out.push(rev[i])
  return true
}

function diffRange(a,a0,a1,b,b0,b1,out,depth=0){
  while(a0<a1&&b0<b1&&a[a0]===b[b0]){
    out.push({type:'same',oldNo:a0+1,newNo:b0+1,text:a[a0]})
    a0++;b0++
  }
  let suffix=0
  while(a1-suffix>a0&&b1-suffix>b0&&a[a1-1-suffix]===b[b1-1-suffix])suffix++
  const ma1=a1-suffix,mb1=b1-suffix
  const m=ma1-a0,n=mb1-b0
  if(m===0){
    for(let j=b0;j<mb1;j++)out.push({type:'add',oldNo:null,newNo:j+1,text:b[j]})
  }else if(n===0){
    for(let i=a0;i<ma1;i++)out.push({type:'del',oldNo:i+1,newNo:null,text:a[i]})
  }else if(m*n<=65536){
    lcsRange(a,a0,ma1,b,b0,mb1,out)
  }else{
    const anchors=depth<48?patienceAnchors(a,a0,ma1,b,b0,mb1):[]
    if(anchors.length){
      let curA=a0,curB=b0
      for(const [ia,ib] of anchors){
        if(curA<ia||curB<ib)diffRange(a,curA,ia,b,curB,ib,out,depth+1)
        out.push({type:'same',oldNo:ia+1,newNo:ib+1,text:a[ia]})
        curA=ia+1;curB=ib+1
      }
      if(curA<ma1||curB<mb1)diffRange(a,curA,ma1,b,curB,mb1,out,depth+1)
    }else if(!myersRange(a,a0,ma1,b,b0,mb1,out,256)){
      for(let i=a0;i<ma1;i++)out.push({type:'del',oldNo:i+1,newNo:null,text:a[i]})
      for(let j=b0;j<mb1;j++)out.push({type:'add',oldNo:null,newNo:j+1,text:b[j]})
    }
  }
  for(let k=0;k<suffix;k++){
    out.push({type:'same',oldNo:ma1+k+1,newNo:mb1+k+1,text:a[ma1+k]})
  }
}

export function diffLines(before,after){
  const a=before.split('\n'),b=after.split('\n')
  const ops=[]
  diffRange(a,0,a.length,b,0,b.length,ops,0)
  return ops
}

export function unifiedDiff(before,after,filePath,{context=3}={}){
  if(before===null){
    const lines=after.split('\n')
    return '--- /dev/null\n+++ b/'+filePath+' (new file)\n@@ -0,0 +1,'+lines.length+' @@\n'+lines.map(l=>'+'+l).join('\n')
  }
  if(before===after)return '--- a/'+filePath+'\n+++ b/'+filePath
  const ops=diffLines(before,after)
  const keep=new Uint8Array(ops.length)
  for(let k=0;k<ops.length;k++){
    if(ops[k].type!=='same'){
      for(let u=Math.max(0,k-context);u<=Math.min(ops.length-1,k+context);u++)keep[u]=1
    }
  }
  const out=['--- a/'+filePath,'+++ b/'+filePath]
  for(let k=0;k<ops.length;){
    if(!keep[k]){k++;continue}
    let end=k
    while(end<ops.length&&keep[end])end++
    let oldStart=0,newStart=0,oldCount=0,newCount=0
    for(let u=k;u<end;u++){
      const o=ops[u]
      if(o.type!=='add'){if(!oldStart)oldStart=o.oldNo;oldCount++}
      if(o.type!=='del'){if(!newStart)newStart=o.newNo;newCount++}
    }
    out.push('@@ -'+oldStart+','+oldCount+' +'+newStart+','+newCount+' @@')
    for(let u=k;u<end;u++){
      const o=ops[u]
      out.push((o.type==='add'?'+':o.type==='del'?'-':' ')+o.text)
    }
    k=end
  }
  return out.join('\n')
}

export function truncateDiffNotice(diffText,maxChars){
  if(typeof diffText!=='string'||diffText.length<=maxChars)return diffText
  const minBudget=Math.max(240,maxChars)
  const headBudget=Math.floor(minBudget*0.58)
  const tailBudget=Math.floor(minBudget*0.32)
  let head=diffText.slice(0,headBudget)
  const headNl=head.lastIndexOf('\n')
  if(headNl>headBudget*0.5)head=head.slice(0,headNl)
  let tail=diffText.slice(diffText.length-tailBudget)
  const tailNl=tail.indexOf('\n')
  if(tailNl!==-1&&tailNl<tailBudget*0.5)tail=tail.slice(tailNl+1)
  const middle=diffText.slice(head.length,Math.max(head.length,diffText.length-tail.length))
  const omittedLines=middle?middle.split('\n').length:0
  const omittedChars=middle.length
  return head+'\n... [差异过长，已省略中间约 '+omittedLines+' 行 / '+omittedChars+' 字符，已保留头部与尾部关键改动；请勿将省略段视为缺失] ...\n'+tail
}

export function formatBatchDiffs(changes,{maxTotal=44000,minPerFile=2400}={}){
  if(!Array.isArray(changes)||!changes.length)return ''
  const items=changes.map(c=>({path:c.path,text:unifiedDiff(c.before??null,c.after,c.path)}))
  const sepLen=2*(items.length-1)
  const rawTotal=items.reduce((sum,x)=>sum+x.text.length,0)+sepLen
  if(rawTotal<=maxTotal)return items.map(x=>x.text).join('\n\n')
  // Allocate fair per-file budgets (water-filling) so one large file never starves other changed files.
  const budgets=new Array(items.length).fill(0)
  const order=items.map((_,i)=>i).sort((a,b)=>items[a].text.length-items[b].text.length)
  let remaining=Math.max(items.length*300,maxTotal-sepLen)
  let left=items.length
  for(const idx of order){
    const fair=Math.max(300,Math.floor(remaining/left))
    if(items[idx].text.length<=fair){
      budgets[idx]=items[idx].text.length
      remaining-=budgets[idx]
    }else{
      budgets[idx]=Math.max(Math.min(minPerFile,fair),fair)
      remaining-=budgets[idx]
    }
    left--
  }
  return items.map((x,i)=>truncateDiffNotice(x.text,budgets[i])).join('\n\n')
}
