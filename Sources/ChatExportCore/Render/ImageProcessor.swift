import CoreGraphics
import Foundation
import ImageIO

/// Prepares images for embedding (DESIGN.md "Images").
public enum ImageProcessor {
    /// Claude's vision pipeline downscales to this, so a scaled export stays as legible as what the
    /// model saw.
    public static let maxLongEdge = 1568
    /// Images at most this size that don't need downscaling are embedded unchanged.
    static let smallImageBytes = 200_000
    static let jpegQuality = 0.8
    /// Only these become `data:` URIs. Others (SVG, for example) get a placeholder.
    static let embeddableTypes: Set<String> = ["image/png", "image/jpeg", "image/gif", "image/webp"]

    enum Rendered: Equatable {
        case embed(mediaType: String, data: Data, width: Int?, height: Int?)
        case placeholder(String)
    }

    static func render(_ image: ImageData, mode: ExportOptions.ImageMode) -> Rendered {
        let mediaType = image.mediaType.lowercased()
        let source = CGImageSourceCreateWithData(image.data as CFData, nil)
        let size = source.flatMap(pixelSize)
        let original = Rendered.embed(mediaType: mediaType, data: image.data, width: size?.width, height: size?.height)

        // Images ImageIO can't read would show as broken icons, so they get a placeholder too.
        guard embeddableTypes.contains(mediaType), mode != .omit, let source, let size else {
            return .placeholder(placeholderText(mediaType: mediaType, size: size))
        }
        guard mode == .scaled, mediaType != "image/gif" else { return original }

        let needsResize = max(size.width, size.height) > maxLongEdge
        if !needsResize, image.data.count <= smallImageBytes { return original }

        let decoded: CGImage? = if needsResize {
            CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: maxLongEdge,
            ] as CFDictionary)
        } else {
            CGImageSourceCreateImageAtIndex(source, 0, nil)
        }
        guard let decoded else { return original }

        // Alpha needs PNG. Opaque images try JPEG and PNG, since flat screenshots are often smaller
        // as PNG. The smallest of the candidates and the original wins.
        let types = hasAlpha(decoded) ? [("public.png", "image/png")] : [("public.jpeg", "image/jpeg"), ("public.png", "image/png")]
        let best = types.compactMap { type, media in encode(decoded, type: type).map { (media, $0) } }
            .min { $0.1.count < $1.1.count }
        guard let (encodedType, encoded) = best, encoded.count < image.data.count else { return original }
        return .embed(mediaType: encodedType, data: encoded, width: decoded.width, height: decoded.height)
    }

    static func placeholderText(mediaType: String, size: (width: Int, height: Int)?) -> String {
        if let size { return "[image: \(size.width)×\(size.height), \(mediaType)]" }
        return "[image: \(mediaType)]"
    }

    private static func pixelSize(_ source: CGImageSource) -> (width: Int, height: Int)? {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue
        else { return nil }
        // EXIF orientations 5–8 rotate by 90°, so the displayed width is the stored height.
        let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        return orientation >= 5 ? (height, width) : (width, height)
    }

    private static func hasAlpha(_ image: CGImage) -> Bool {
        switch image.alphaInfo {
        case .none, .noneSkipFirst, .noneSkipLast: false
        default: true
        }
    }

    private static func encode(_ image: CGImage, type: String) -> Data? {
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, type as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [
            kCGImageDestinationLossyCompressionQuality: jpegQuality,
        ] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return output as Data
    }
}
