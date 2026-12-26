import AppKit
for (name,color) in [("before",NSColor.white),("after",NSColor.systemBlue)] {
    let frame = NSImage(size: NSSize(width: 960, height: 600))
    frame.lockFocus()
    color.setFill()
    NSRect(x: 0,y: 0,width: 960,height: 600).fill()
    ("Telos " + name as NSString).draw(at: NSPoint(x: 45,y: 360), withAttributes: [.font:NSFont.systemFont(ofSize:48)])
    frame.unlockFocus()
    let jpg = NSBitmapImageRep(data: frame.tiffRepresentation!)!.representation(using:.jpeg,properties:[:])!
    try jpg.write(to:URL(fileURLWithPath:CommandLine.arguments[1]+"/"+name+".jpg"))
}
