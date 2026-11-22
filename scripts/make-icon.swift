// Draws the app icon at every size an .iconset needs. scripts/bundle.sh compiles and runs this,
// then turns the iconset into AppIcon.icns with iconutil. Usage: make-icon <output.iconset>
//
// The design: a speech bubble with lines of text on an indigo squircle, plus an orange badge with
// an export arrow. Everything is drawn from vectors, so each size is crisp.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

func color(_ hex: UInt32, alpha: CGFloat = 1) -> CGColor {
    CGColor(
        srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
        blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
}

/// Draws the icon in a 1024-point space, scaled to `pixels`.
func drawIcon(pixels: Int) -> CGImage {
    let context = CGContext(
        data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.scaleBy(x: CGFloat(pixels) / 1024, y: CGFloat(pixels) / 1024)
    context.setLineCap(.round)
    context.setLineJoin(.round)

    // Body: the macOS icon grid's 824-point rounded square, with a soft shadow.
    let body = CGRect(x: 100, y: 100, width: 824, height: 824)
    let bodyPath = CGPath(roundedRect: body, cornerWidth: 185, cornerHeight: 185, transform: nil)
    context.saveGState()
    context.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: color(0x000000, alpha: 0.3))
    context.addPath(bodyPath)
    context.setFillColor(color(0x4B3FC9))
    context.fillPath()
    context.restoreGState()

    context.saveGState()
    context.addPath(bodyPath)
    context.clip()
    let gradient = CGGradient(
        colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [color(0x5C8DFF), color(0x5A3CD6)] as CFArray,
        locations: [0, 1])!
    context.drawLinearGradient(gradient, start: CGPoint(x: 512, y: 924), end: CGPoint(x: 512, y: 100), options: [])
    context.restoreGState()

    // Speech bubble with a tail at the lower left.
    let bubble = CGMutablePath()
    bubble.addRoundedRect(in: CGRect(x: 220, y: 360, width: 584, height: 400), cornerWidth: 90, cornerHeight: 90)
    bubble.move(to: CGPoint(x: 300, y: 380))
    bubble.addLine(to: CGPoint(x: 250, y: 260))
    bubble.addLine(to: CGPoint(x: 420, y: 370))
    bubble.closeSubpath()
    context.saveGState()
    context.setShadow(offset: CGSize(width: 0, height: -6), blur: 14, color: color(0x1B1060, alpha: 0.35))
    context.addPath(bubble)
    context.setFillColor(color(0xFFFFFF))
    context.fillPath()
    context.restoreGState()

    // Lines of text.
    context.setStrokeColor(color(0x8A93C8))
    context.setLineWidth(44)
    for (y, end) in [(650.0, 690.0), (560.0, 690.0), (470.0, 560.0)] {
        context.move(to: CGPoint(x: 330, y: y))
        context.addLine(to: CGPoint(x: end, y: y))
    }
    context.strokePath()

    // Export badge: an orange disc with an up-right arrow.
    let badge = CGRect(x: 600, y: 170, width: 250, height: 250)
    context.saveGState()
    context.setShadow(offset: CGSize(width: 0, height: -6), blur: 14, color: color(0x1B1060, alpha: 0.4))
    context.setFillColor(color(0xFF8A3D))
    context.fillEllipse(in: badge)
    context.restoreGState()
    context.setStrokeColor(color(0xFFFFFF))
    context.setLineWidth(34)
    context.move(to: CGPoint(x: 675, y: 245))
    context.addLine(to: CGPoint(x: 778, y: 348))
    context.move(to: CGPoint(x: 700, y: 348))
    context.addLine(to: CGPoint(x: 778, y: 348))
    context.addLine(to: CGPoint(x: 778, y: 270))
    context.strokePath()

    return context.makeImage()!
}

func writePNG(_ image: CGImage, to url: URL) {
    guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { fatalError("can't create \(url.path)") }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { fatalError("can't write \(url.path)") }
}

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write(Data("usage: make-icon <output.iconset>\n".utf8))
    exit(2)
}
let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = scale == 1 ? "icon_\(points)x\(points).png" : "icon_\(points)x\(points)@2x.png"
        writePNG(drawIcon(pixels: points * scale), to: output.appendingPathComponent(name))
    }
}
