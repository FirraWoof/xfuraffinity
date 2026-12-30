export type ContentType = 'image/jpeg' | 'image/png' | 'image/gif' | 'video/mp4';

export type AudioContentType = 'audio/mpeg' | 'audio/ogg' | 'audio/wav' | 'audio/flac' | 'audio/mp4';

export type SubmissionInfo = {
  url: string;
  title: string;
  description: string;
  descriptionHtml: string;
  viewCount: number;
  commentCount: number;
  faveCount: number;
  imageUrl: string;
  contentType: ContentType;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  thumbnailUrl: string;
  artistName: string;
  artistUrl: string;
};

export type StoryInfo = {
  url: string;
  title: string;
  description: string;
  descriptionHtml: string;
  viewCount: number;
  commentCount: number;
  faveCount: number;
  thumbnailUrl: string;
  artistName: string;
  artistUrl: string;
  excerpt: string | null;
};

export type MusicInfo = {
  url: string;
  title: string;
  description: string;
  descriptionHtml: string;
  viewCount: number;
  commentCount: number;
  faveCount: number;
  thumbnailUrl: string;
  artistName: string;
  artistUrl: string;
  audioUrl: string;
  audioContentType: AudioContentType;
  audioSizeBytes: number;
};

export type ExternalInfo = Pick<SubmissionInfo, 'url' | 'title' | 'description' | 'artistName' | 'artistUrl'> & {
  thumbnail: { url: string; contentType: 'image/jpeg' | 'image/png' | 'image/gif' } | null;
};

export type ServerErrorDetail = {
  status: number;
  statusText: string;
  cfRay: string | null;
  bodySnippet: string;
};

export type SubmissionResult =
  | { type: 'image'; info: SubmissionInfo }
  | { type: 'story'; info: StoryInfo }
  | { type: 'music'; info: MusicInfo }
  | { type: 'external'; info: ExternalInfo }
  | { type: 'flash' }
  | { type: 'notFound' }
  | { type: 'pendingDeletion' }
  | { type: 'serverError'; detail: ServerErrorDetail }
  | { type: 'unauthenticated' }
  | { type: 'accountDisabled' }
  | { type: 'blocked' }
  | { type: 'temporarilyOffline' };
