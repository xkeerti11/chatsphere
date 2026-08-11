'use client'
import { Mic, MicOff, PhoneOff } from 'lucide-react'
import { Avatar } from '@/components/ui/Avatar'
import type { CallState } from '@/hooks/useWebRTC'

interface Props {
  callState: CallState
  remoteName: string
  remotePic?: string
  isMuted: boolean
  callDuration: number
  onMute: () => void
  onEnd: () => void
  remoteAudioRef?: React.RefObject<HTMLAudioElement | null>
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60).toString().padStart(2, '0')
  const s = (seconds % 60).toString().padStart(2, '0')
  return `${m}:${s}`
}

export function ActiveCallScreen({
  callState,
  remoteName,
  remotePic,
  isMuted,
  callDuration,
  onMute,
  onEnd,
}: Props) {
  const statusText = {
    calling: 'Calling...',
    incoming: 'Connecting...',
    connected: formatDuration(callDuration),
    ended: 'Call ended',
    idle: '',
  }[callState]

  return (
    <div className="fixed inset-0 z-[9998] flex h-dvh min-w-0 flex-col items-center justify-center overflow-hidden bg-gradient-to-b from-gray-900 to-gray-800 px-4 py-[max(1rem,env(safe-area-inset-top))]">
      {/* Remote user info */}
      <div className="mb-8 flex min-w-0 flex-col items-center gap-4 sm:mb-12">
        <div className="relative">
          <Avatar
            name={remoteName}
            src={remotePic}
            size="xl"
            className="h-24 w-24 text-2xl sm:h-28 sm:w-28 sm:text-3xl"
          />
          {callState === 'connected' && (
            <span className="absolute bottom-1 right-1 h-4 w-4 rounded-full border-2 border-white bg-green-500" />
          )}
        </div>
        <div className="min-w-0 max-w-full text-center">
          <p className="mb-2 max-w-[min(20rem,90vw)] truncate text-xl font-bold text-white sm:text-2xl">
            {remoteName}
          </p>
          <p className={`text-sm font-medium ${callState === 'connected' ? 'text-green-400' : 'text-gray-400'}`}>
            {statusText}
          </p>
        </div>
      </div>

      {/* Call controls */}
      <div className="flex items-center gap-4 sm:gap-6">
        {/* Mute button */}
        <button
          onClick={onMute}
          className={`flex h-14 w-14 items-center justify-center rounded-full transition-all active:scale-95 sm:h-16 sm:w-16 ${
            isMuted ? 'bg-white text-gray-900' : 'bg-white/20 text-white hover:bg-white/30'
          }`}
        >
          {isMuted ? <MicOff size={24} /> : <Mic size={24} />}
        </button>

        {/* End call button */}
        <button
          onClick={onEnd}
          className="flex h-16 w-16 items-center justify-center rounded-full bg-red-500 text-white shadow-lg transition-all hover:bg-red-600 active:scale-95 sm:h-20 sm:w-20"
        >
          <PhoneOff size={28} />
        </button>
      </div>

      {/* Mute label */}
      {isMuted && <p className="mt-6 text-sm font-medium text-yellow-400">Microphone muted</p>}
    </div>
  )
}
