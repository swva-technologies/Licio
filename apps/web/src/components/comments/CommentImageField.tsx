// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The image half of a comment (SPEC §6.6): one JPEG/PNG/WebP/AVIF or GIF, with
// the alternative text the server requires. Folded behind one button, so a text
// comment stays a text box. The file goes nowhere until the comment is posted:
// the composer uploads it then, through the same scan-gated path as story media.
import { MAX_GIF_BYTES, MAX_IMAGE_BYTES, UPLOAD_IMAGE_TYPES } from '@licio/shared';
import { useEffect, useState } from 'react';
import { useT } from '../../i18n/index.js';
import { mintObjectUrl, sanitizeBlobUrl } from '../../lib/blob-url.js';
import { Attachment } from '../composer/ComposerAffordances/index.js';
import { Button } from '../ui/Button/index.js';
import { Icon } from '../ui/Icon/index.js';
import { Input } from '../ui/Input/index.js';

/** An image chosen for a comment and not yet uploaded. */
export interface CommentImage {
  file: File;
  altText: string;
}

/** The byte limit the upload route applies to this file. */
export const commentImageMaxBytes = (file: File): number =>
  file.type === 'image/gif' ? MAX_GIF_BYTES : MAX_IMAGE_BYTES;

export function CommentImageField({
  image,
  onChange,
  error,
  busy,
}: {
  image: CommentImage | null;
  onChange: (image: CommentImage | null) => void;
  /** Why the image could not be sent, shown beside it. */
  error: string | null;
  /** The comment is being sent with this image, so it cannot change now. */
  busy: boolean;
}): React.ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const file = image?.file ?? null;

  // The object URL lives exactly as long as the file it shows.
  useEffect(() => {
    if (file === null) return;
    const url = mintObjectUrl(file);
    setPreviewUrl(url);
    return () => {
      setPreviewUrl(null);
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [file]);
  const previewSrc = previewUrl === null ? null : sanitizeBlobUrl(previewUrl);

  if (!open && image === null) {
    return (
      <div>
        <Button type="button" variant="ghost" onClick={() => setOpen(true)}>
          <Icon name="paperclip" className="size-4" />
          {t('comments.image.add', 'Add an image')}
        </Button>
      </div>
    );
  }
  return (
    <fieldset disabled={busy} className="flex flex-col gap-2 rounded-md border border-line p-3">
      <legend className="sr-only">{t('comments.image.group', 'Image in this comment')}</legend>
      <Attachment
        label={t('comments.image.file', 'Image or GIF')}
        accept={UPLOAD_IMAGE_TYPES.join(',')}
        onFilesChange={([picked]) =>
          onChange(picked === undefined ? null : { file: picked, altText: image?.altText ?? '' })
        }
      />
      {previewSrc !== null ? (
        <img
          src={previewSrc}
          alt={t('comments.image.preview', 'Selected image preview')}
          className="max-h-48 w-auto self-start rounded-md object-contain"
        />
      ) : null}
      {image !== null ? (
        <Input
          label={t('comments.image.alt', 'Describe the image (required)')}
          value={image.altText}
          maxLength={500}
          onChange={(event) => onChange({ ...image, altText: event.target.value })}
          helperText={t('comments.image.altHelp', 'For people who cannot see it.')}
        />
      ) : (
        <div>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            {t('comments.image.close', 'No image')}
          </Button>
        </div>
      )}
      {error !== null ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
