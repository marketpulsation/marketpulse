import AVFoundation
import Capacitor
import Speech
import UIKit

/// Listens for spoken commands while the player has voice switched on.
/// The speech is turned into text on the iPhone itself. Nothing is recorded, saved or sent, and a device
/// that can only do this over the internet isn't supported. The web side decides which words count.
@objc(VoicePlugin)
public class VoicePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VoicePlugin"
    public let jsName = "Voice"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "next", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    /// Hands the microphone's sound to whichever request is open. The sound arrives on its own thread.
    private final class Feed {
        private let lock = NSLock()
        private var request: SFSpeechAudioBufferRecognitionRequest?

        func use(_ new: SFSpeechAudioBufferRecognitionRequest?) {
            lock.lock()
            let old = request
            request = new
            lock.unlock()
            old?.endAudio()
        }

        func append(_ buffer: AVAudioPCMBuffer) {
            lock.lock()
            request?.append(buffer)
            lock.unlock()
        }
    }

    // Everything below is only touched on the main thread
    private let feed = Feed()
    private var recognizer: SFSpeechRecognizer?
    private var engine: AVAudioEngine?
    private var task: SFSpeechRecognitionTask?
    private var words: [String] = []
    private var turn = 0 // results from an earlier turn are ignored
    private var failures = 0
    private var wanted = false // off again while Apple's permission windows were still open

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(interrupted), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        center.addObserver(self, selector: #selector(soundChanged), name: .AVAudioEngineConfigurationChange, object: nil)
        center.addObserver(self, selector: #selector(sessionInterrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    }

    /// Starts listening for { words: [String] }. Apple asks for permission the first time.
    /// Rejects with the code "denied", "unsupported" or "failed". Sends "heard" { text } and "stopped" events.
    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.words = call.getArray("words", String.self) ?? []
            self.wanted = true
            guard let recognizer = self.recognizer ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")), recognizer.supportsOnDeviceRecognition else {
                self.wanted = false
                call.reject("This device can't listen offline", "unsupported")
                return
            }
            self.recognizer = recognizer
            SFSpeechRecognizer.requestAuthorization { speech in
                guard speech == .authorized else {
                    call.reject("Speech recognition isn't allowed", "denied")
                    return
                }
                AVAudioSession.sharedInstance().requestRecordPermission { microphone in
                    DispatchQueue.main.async {
                        guard microphone else {
                            call.reject("The microphone isn't allowed", "denied")
                            return
                        }
                        guard self.wanted else {
                            call.reject("Switched off", "failed")
                            return
                        }
                        do {
                            try self.openMicrophone()
                            self.listen()
                            call.resolve()
                        } catch {
                            self.close()
                            call.reject(error.localizedDescription, "failed")
                        }
                    }
                }
            }
        }
    }

    /// Forgets what was said so far and keeps listening
    @objc func next(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.engine != nil { self.listen() }
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.close()
            call.resolve()
        }
    }

    private func openMicrophone() throws {
        guard engine == nil else { return }
        let session = AVAudioSession.sharedInstance()
        // The game's own sounds and music from other apps keep playing, through the speaker
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .mixWithOthers, .allowBluetoothA2DP])
        // An iPhone mutes vibration while the microphone is on, unless the app asks for both
        try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true)
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw NSError(domain: "Voice", code: 1, userInfo: [NSLocalizedDescriptionKey: "No microphone"])
        }
        let feed = self.feed
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in feed.append(buffer) }
        engine.prepare()
        self.engine = engine
        try engine.start()
    }

    private func listen() {
        guard let recognizer = recognizer, engine != nil else { return }
        turn += 1
        let mine = turn
        task?.cancel()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = .confirmation
        request.contextualStrings = words
        feed.use(request)
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self = self, self.turn == mine, self.engine != nil else { return }
                if let result = result {
                    self.failures = 0
                    self.notifyListeners("heard", data: ["text": result.bestTranscription.formattedString])
                }
                guard error != nil || result?.isFinal == true else { return }
                // A turn ends by itself after a silence or about a minute. Start the next one, but not forever if it keeps failing
                if error != nil { self.failures += 1 }
                if self.failures > 20 {
                    self.interrupted()
                    return
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                    if self.turn == mine { self.listen() }
                }
            }
        }
    }

    private func close() {
        wanted = false
        turn += 1
        failures = 0
        task?.cancel()
        task = nil
        feed.use(nil)
        guard let engine = engine else { return }
        self.engine = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(.ambient, options: [.mixWithOthers])
    }

    /// The app was left or a call came in: the microphone goes off and the game is told
    @objc private func interrupted() {
        DispatchQueue.main.async {
            guard self.engine != nil else { return }
            self.close()
            self.notifyListeners("stopped", data: [:])
        }
    }

    /// Headphones came or went, which stops the engine. Carry on with the new microphone, or switch off if that fails
    @objc private func soundChanged() {
        DispatchQueue.main.async {
            guard let engine = self.engine, !engine.isRunning else { return }
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
            do {
                try self.openMicrophone()
                self.listen()
            } catch {
                self.close()
                self.notifyListeners("stopped", data: [:])
            }
        }
    }

    @objc private func sessionInterrupted(_ note: Notification) {
        let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        if type == AVAudioSession.InterruptionType.began.rawValue { interrupted() }
    }
}
