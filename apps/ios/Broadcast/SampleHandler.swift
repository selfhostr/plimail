import LiveKit

/// The broadcast extension of the screen sharing in the voice rooms: iOS starts it from its broadcast sheet and it sends the
/// images to the app (LiveKit's own handler, through a socket in the App Group), which publishes them in the call. It holds
/// nothing else: iOS gives an extension about 50 MB.
class SampleHandler: LKSampleHandler {
    override var enableLogging: Bool { false }
}
