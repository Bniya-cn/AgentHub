import Cocoa
let dest=URL(fileURLWithPath:CommandLine.arguments[1])
for s in [16,32,128,256,512] {
  for scale in [1,2] {
    let w=s*scale
    let rep=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:w,pixelsHigh:w,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:rep)
    let tr=NSAffineTransform()
    tr.scale(by:CGFloat(w)/1024)
    tr.concat()
    let box=NSBezierPath(roundedRect:NSRect(x:72,y:80,width:880,height:880),xRadius:204,yRadius:204)
    let shadow=NSShadow()
    shadow.shadowOffset=NSSize(width:0,height:-16)
    shadow.shadowBlurRadius=24
    shadow.shadowColor=NSColor.black.withAlphaComponent(0.23)
    shadow.set()
    NSColor(red:0.09,green:0.15,blue:0.13,alpha:1).setFill()
    box.fill()
    NSShadow().set()
    NSGradient(starting:NSColor(red:0.17,green:0.25,blue:0.22,alpha:1),ending:NSColor(red:0.06,green:0.11,blue:0.1,alpha:1))!.draw(in:box,angle:-90)
    let path=NSBezierPath()
    path.move(to:NSPoint(x:225,y:321))
    path.line(to:NSPoint(x:456,y:751))
    path.curve(to:NSPoint(x:568,y:751),controlPoint1:NSPoint(x:480,y:797),controlPoint2:NSPoint(x:544,y:797))
    path.line(to:NSPoint(x:799,y:321))
    path.curve(to:NSPoint(x:756,y:250),controlPoint1:NSPoint(x:819,y:284),controlPoint2:NSPoint(x:796,y:250))
    path.line(to:NSPoint(x:635,y:250))
    path.line(to:NSPoint(x:512,y:457))
    path.line(to:NSPoint(x:389,y:250))
    path.line(to:NSPoint(x:268,y:250))
    path.curve(to:NSPoint(x:225,y:321),controlPoint1:NSPoint(x:228,y:250),controlPoint2:NSPoint(x:205,y:284))
    path.close()
    NSGradient(starting:NSColor(red:0.67,green:1,blue:0.84,alpha:1),ending:NSColor(red:0.31,green:0.79,blue:0.59,alpha:1))!.draw(in:path,angle:-90)
    NSColor(red:0.09,green:0.15,blue:0.13,alpha:1).setFill()
    NSRect(x:341,y:461,width:342,height:63).fill()
    NSGraphicsContext.restoreGraphicsState()
    let fn="icon_\(s)x\(s)"+(scale==2 ? "@2x":"")+".png"
    try rep.representation(using:.png,properties:[:])!.write(to:dest.appendingPathComponent(fn))
  }
}
