// Trusted affine renderer. Inputs are validated by animation.py, never scripts.
import CoreImage
import Foundation
import Metal

guard let device = MTLCreateSystemDefaultDevice() else { exit(1) }
let context = CIContext(mtlDevice: device, options: [.cacheIntermediates: false])
if CommandLine.arguments.count == 1 {
    print("Camera effects: Metal")
    exit(0)
}
let w = Int(CommandLine.arguments[1])!
let h = Int(CommandLine.arguments[2])!
let space = CGColorSpaceCreateDeviceRGB()
let bitmap = try Data(contentsOf: URL(fileURLWithPath: "source.rgba"))
let source = CIImage(bitmapData: bitmap, bytesPerRow: 4*w,
                     size: CGSize(width: w, height: h), format: .RGBA8, colorSpace: space)
let moves = try JSONDecoder().decode([[Double]].self,
    from: FileHandle.standardInput.readDataToEndOfFile())
let bounds = CGRect(x: 0, y: 0, width: w, height: h)
var buffer = [UInt8](repeating: 0, count: 4*w*h)
for move in moves {
    autoreleasepool {
        let matrix = CGAffineTransform(translationX: bounds.midX + move[1]*Double(w),
                                       y: bounds.midY - move[2]*Double(h))
            .rotated(by: -move[3] * .pi / 180)
            .scaledBy(x: move[0], y: move[0])
            .translatedBy(x: -bounds.midX, y: -bounds.midY)
        let image = source.transformed(by: matrix)
        buffer.withUnsafeMutableBytes { bytes in
            context.render(image, toBitmap: bytes.baseAddress!, rowBytes: w*4,
                           bounds: bounds, format: .RGBA8, colorSpace: space)
        }
        FileHandle.standardOutput.write(Data(buffer))
    }
}
