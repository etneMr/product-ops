// Lấy N khung hình đều nhau từ một video bằng AVFoundation (có sẵn trên macOS, không cần ffmpeg).
// usage: extract-frames <video> <outDir> <count> <maxSide>
// In ra: dòng đầu là độ dài giây, các dòng sau là đường dẫn file jpg.
import AVFoundation
import AppKit

let args = CommandLine.arguments
guard args.count >= 5, let count = Int(args[3]), let maxSide = Double(args[4]), count > 0 else {
    FileHandle.standardError.write("usage: extract-frames <video> <outDir> <count> <maxSide>\n".data(using: .utf8)!)
    exit(2)
}
let asset = AVURLAsset(url: URL(fileURLWithPath: args[1]))
let seconds = CMTimeGetSeconds(asset.duration)
guard seconds.isFinite, seconds > 0 else {
    FileHandle.standardError.write("không đọc được độ dài video\n".data(using: .utf8)!)
    exit(1)
}
try? FileManager.default.createDirectory(atPath: args[2], withIntermediateDirectories: true)
let gen = AVAssetImageGenerator(asset: asset)
gen.appliesPreferredTrackTransform = true
gen.maximumSize = CGSize(width: maxSide, height: maxSide)
gen.requestedTimeToleranceBefore = .positiveInfinity
gen.requestedTimeToleranceAfter = .positiveInfinity
print(String(format: "%.1f", seconds))
var wrote = 0
for i in 0..<count {
    let t = CMTime(seconds: seconds * (Double(i) + 0.5) / Double(count), preferredTimescale: 600)
    guard let cg = try? gen.copyCGImage(at: t, actualTime: nil) else { continue }
    let rep = NSBitmapImageRep(cgImage: cg)
    guard let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else { continue }
    let path = (args[2] as NSString).appendingPathComponent(String(format: "frame-%02d.jpg", i + 1))
    try? jpg.write(to: URL(fileURLWithPath: path))
    print(path)
    wrote += 1
}
exit(wrote > 0 ? 0 : 1)
