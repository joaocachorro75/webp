import React, { useState, useEffect } from 'react';
import { Tv, Film, Clapperboard } from 'lucide-react';

interface MediaPosterProps {
  src?: string | null;
  title: string;
  variant: 'live' | 'movie' | 'series';
  className?: string;
}

function getInitials(title: string): string {
  const words = title
    .replace(/[\[\]()|•·-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'TV';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export default function MediaPoster({ src, title, variant, className = '' }: MediaPosterProps) {
  const cleanSrc = typeof src === 'string' && src.trim() ? src.trim() : null;
  const [stage, setStage] = useState<'direct' | 'proxy' | 'fallback'>(
    cleanSrc ? 'direct' : 'fallback'
  );

  useEffect(() => {
    setStage(cleanSrc ? 'direct' : 'fallback');
  }, [cleanSrc]);

  const isLive = variant === 'live';

  const resolvedUrl =
    stage === 'direct'
      ? cleanSrc
      : stage === 'proxy' && cleanSrc
        ? `/api/image?url=${encodeURIComponent(cleanSrc)}`
        : null;

  const handleError = () => {
    if (stage === 'direct' && cleanSrc && cleanSrc.startsWith('http')) {
      setStage('proxy');
    } else {
      setStage('fallback');
    }
  };

  if (!resolvedUrl || stage === 'fallback') {
    const Icon = isLive ? Tv : variant === 'movie' ? Film : Clapperboard;
    return (
      <div
        className={`w-full h-full flex flex-col items-center justify-center p-4 text-center bg-gradient-to-br from-[#181B23] to-[#101218] select-none ${className}`}
      >
        <div className="w-11 h-11 rounded-xl bg-white/[0.04] border border-white/[0.07] flex items-center justify-center mb-2.5 text-zinc-500">
          <Icon className="w-5 h-5" />
        </div>
        <span className="text-xs font-semibold tracking-tight text-zinc-400 font-mono">
          {getInitials(title)}
        </span>
      </div>
    );
  }

  return (
    <div
      className={`w-full h-full flex items-center justify-center ${
        isLive ? 'bg-[#141720] p-4' : 'bg-[#12141A]'
      } ${className}`}
    >
      <img
        src={resolvedUrl}
        alt={title}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={handleError}
        className={
          isLive
            ? 'max-w-full max-h-full object-contain'
            : 'w-full h-full object-cover'
        }
      />
    </div>
  );
}
