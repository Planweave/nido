import AppKit

// Draws the app icon: three board cells in a honeycomb. Usage: icon <file.png>
let image = NSBitmapImageRep(
  bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8, samplesPerPixel: 4,
  hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
NSColor(red: 0.13, green: 0.14, blue: 0.17, alpha: 1).setFill()
NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 185, yRadius: 185).fill()
for (x, y, alpha) in [(512.0, 650.0, 1.0), (385.0, 430.0, 0.75), (639.0, 430.0, 0.5)] {
  let cell = NSBezierPath()
  for i in 0..<6 {
    let angle = Double(i) * .pi / 3 + .pi / 6
    let point = NSPoint(x: x + 130 * cos(angle), y: y + 130 * sin(angle))
    if i == 0 { cell.move(to: point) } else { cell.line(to: point) }
  }
  cell.close()
  NSColor(red: 0.96, green: 0.69, blue: 0.2, alpha: alpha).setFill()
  cell.fill()
}
try! image.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
