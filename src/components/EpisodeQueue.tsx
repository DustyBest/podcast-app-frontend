import type { Episode } from '../types';

interface EpisodeQueueProps {
  episodes: Episode[];
  currentUrl: string;
  heard: ReadonlySet<string>;
  failed: ReadonlySet<string>;
  onSelect: (episode: Episode) => void;
}

function formatAge(pubDate?: string) {
  const minutes = Math.floor((Date.now() - new Date(pubDate ?? '').getTime()) / 60000);
  if (Number.isNaN(minutes)) return '';
  if (minutes < 60) return `${Math.max(minutes, 0)} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} hr ago`;
  const days = Math.floor(minutes / (24 * 60));
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

function EpisodeQueue({ episodes, currentUrl, heard, failed, onSelect }: EpisodeQueueProps) {
  return (
    <ul className="mt-4 bg-gray-900 rounded-lg shadow-lg divide-y divide-gray-800 overflow-hidden" aria-label="Episodes">
      {episodes.map((episode) => {
        const isCurrent = episode.audioUrl === currentUrl;
        const isHeard = heard.has(episode.audioUrl);
        const isFailed = failed.has(episode.audioUrl);
        const status = isFailed ? 'Unavailable' : isCurrent ? 'Current' : isHeard ? 'Heard' : '';

        return (
          <li key={episode.audioUrl}>
            <button
              type="button"
              onClick={() => onSelect(episode)}
              aria-current={isCurrent || undefined}
              className={`w-full min-h-14 px-4 py-3 text-left transition-colors hover:bg-gray-800 active:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-400 ${
                isCurrent ? 'bg-gray-800' : ''
              }`}
            >
              <span className="flex justify-between gap-3 text-xs text-gray-400">
                <span>{[episode.source, formatAge(episode.pubDate)].filter(Boolean).join(' · ')}</span>
                {status && (
                  <span className={`shrink-0 ${isFailed ? 'text-red-300' : isCurrent ? 'text-orange-300' : ''}`}>
                    {status}
                  </span>
                )}
              </span>
              <span className={`mt-0.5 text-sm line-clamp-2 ${isHeard && !isCurrent ? 'text-gray-400' : 'text-white'}`}>
                {episode.title?.trim() || episode.source}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default EpisodeQueue;
