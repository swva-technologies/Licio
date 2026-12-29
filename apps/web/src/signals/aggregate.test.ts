// SPDX-License-Identifier: AGPL-3.0-or-later
import { attentionAggregateSchema } from '@licio/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AggregateInput, AggregateUploader, buildAggregate } from './aggregate.js';
import { noteAttentionRateLimited, resetAttentionCooldown } from './attention-cooldown.js';

const INPUT: AggregateInput = {
  storyId: '11111111-1111-4111-8111-111111111111',
  identifier: '99999999-9999-4999-8999-999999999999',
  privacyLevel: 'standard',
  sessionBucketLabel: '2026-06-09T13:00:00.000Z',
  cappedDwellMs: 45_000,
  sourceOpened: true,
  contextOpened: false,
  distinctReplyDepthLevels: 2,
  returnCount: 1,
  now: Date.UTC(2026, 5, 9, 13, 30),
};

describe('buildAggregate', () => {
  it('produces a valid §22.1 aggregate with the correct buckets', () => {
    const aggregate = buildAggregate(INPUT);
    expect(() => attentionAggregateSchema.parse(aggregate)).not.toThrow();
    expect(aggregate.active_dwell_bucket).toBe('medium'); // 45s → medium
    expect(aggregate.reply_depth_bucket).toBe('moderate'); // 2 → moderate
    expect(aggregate.return_visit_count_bucket).toBe('few'); // 1 → few
    expect(aggregate.source_opened).toBe(true);
    expect(Object.keys(aggregate)).toHaveLength(11);
  });

  it('carries the coarse bucket identifier at minimum privacy', () => {
    const aggregate = buildAggregate({
      ...INPUT,
      identifier: 'privacy-bucket',
      privacyLevel: 'minimum',
    });
    expect(aggregate.user_id_or_privacy_bucket).toBe('privacy-bucket');
    expect(aggregate.privacy_level).toBe('minimum');
  });
});

describe('AggregateUploader', () => {
  it('uploads a batched set of aggregates', async () => {
    const upload = vi.fn().mockResolvedValue({ accepted: 2 });
    const enqueue = vi.fn();
    const uploader = new AggregateUploader({ upload, enqueue });
    uploader.add(buildAggregate(INPUT));
    uploader.add(buildAggregate(INPUT));
    expect(uploader.size).toBe(2);
    await uploader.flush();
    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0]?.[0]).toHaveLength(2);
    expect(uploader.size).toBe(0);
  });

  it('durably enqueues the batch when upload fails (never dropped)', async () => {
    const upload = vi.fn().mockRejectedValue(new Error('offline'));
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const uploader = new AggregateUploader({ upload, enqueue });
    uploader.add(buildAggregate(INPUT));
    await uploader.flush();
    expect(enqueue).toHaveBeenCalledOnce();
    expect(uploader.size).toBe(0);
  });

  it('sends nothing on an empty flush (no empty-but-identifying upload)', async () => {
    const upload = vi.fn();
    const uploader = new AggregateUploader({ upload, enqueue: vi.fn() });
    await uploader.flush();
    expect(upload).not.toHaveBeenCalled();
  });

  describe('flushDurable (page-hide path)', () => {
    afterEach(() => resetAttentionCooldown());

    function leave(upload: () => Promise<unknown>) {
      const calls: string[] = [];
      const uploader = new AggregateUploader({
        upload: () => {
          calls.push('upload');
          return upload();
        },
        enqueue: async () => {
          calls.push('enqueue');
          return 'op-1';
        },
        dequeue: async (id) => calls.push(`dequeue ${id}`),
      });
      uploader.add(buildAggregate(INPUT));
      return { calls, uploader, left: uploader.flushDurable() };
    }

    it('sends at once, queues without waiting, and unqueues what was confirmed', async () => {
      let confirm: (value: unknown) => void = () => undefined;
      const { calls, uploader, left } = leave(
        () =>
          new Promise((resolve) => {
            confirm = resolve;
          }),
      );
      // Synchronously: a closing page may run nothing after its hide event.
      expect(calls).toEqual(['upload', 'enqueue']);
      expect(uploader.size).toBe(0);
      confirm(undefined);
      await left;
      expect(calls).toEqual(['upload', 'enqueue', 'dequeue op-1']);
    });

    it('leaves the batch queued when sending it fails', async () => {
      const { calls, left } = leave(() => Promise.reject(new Error('offline')));
      await left;
      expect(calls).toEqual(['upload', 'enqueue']);
    });

    it('only queues while the server has asked for a pause', async () => {
      noteAttentionRateLimited(30);
      const { calls, left } = leave(() => Promise.resolve());
      await left;
      expect(calls).toEqual(['enqueue']);
    });
  });

  it('rejects a payload carrying a raw trace', () => {
    const uploader = new AggregateUploader({ upload: vi.fn(), enqueue: vi.fn() });
    expect(() => uploader.add({ ...buildAggregate(INPUT), scrollY: 10 } as never)).toThrow(
      /unrecognized/i,
    );
  });

  describe('rate-limit backoff (WS-C.4.4)', () => {
    afterEach(() => resetAttentionCooldown());

    it('keeps the buffer (no upload, no enqueue) while the Retry-After window is open', async () => {
      const upload = vi.fn().mockResolvedValue(undefined);
      const enqueue = vi.fn().mockResolvedValue(undefined);
      let now = 1_000;
      const uploader = new AggregateUploader({ upload, enqueue, now: () => now });
      noteAttentionRateLimited(30, now); // cool down for 30 s from now
      uploader.add(buildAggregate(INPUT));

      await uploader.flush();
      // Backed off: nothing hits the network and the batch is NOT fragmented to
      // the durable queue — it stays buffered to coalesce and send after the window.
      expect(upload).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
      expect(uploader.size).toBe(1);

      now += 30_000; // window elapsed
      await uploader.flush();
      expect(upload).toHaveBeenCalledOnce();
      expect(uploader.size).toBe(0);
    });
  });
});
