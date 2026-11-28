import { PostService } from './services/post.service';
import { StoryService } from './services/story.service';

describe('P1 Community Organization Logo & Avatar S3 Re-Signing', () => {
  it('PostService.resolveMediaUrls strips stale X-Amz params and re-signs organization.logo, quotedPost.organization.logo, and author.avatar', async () => {
    const mockSignedUrlService = {
      generateSignedImageUrl: jest
        .fn()
        .mockImplementation(async (cleanUrl: string) => `${cleanUrl}?X-Amz-Date=20261128T000000Z&signed=fresh`),
      generateSignedVideoUrl: jest.fn(),
    };

    const service = new PostService(
      {} as any,
      {} as any,
      {} as any,
      mockSignedUrlService as any,
    );

    const posts = [
      {
        _id: 'post-1',
        author: {
          _id: 'user-1',
          avatar:
            'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/avatars/u1.png?X-Amz-Date=20261013T000000Z',
        },
        organization: {
          _id: 'org-1',
          name: 'Zeitnah academy',
          logo: 'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/organizations/logos/zeitnah.png?X-Amz-Date=20261013T000000Z',
        },
        quotedPost: {
          _id: 'post-quoted',
          organization: {
            _id: 'org-1',
            name: 'Zeitnah academy',
            logo: 'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/organizations/logos/zeitnah.png?X-Amz-Date=20261013T000000Z',
          },
          media: [],
        },
        media: [],
      },
    ];

    await (service as any).resolveMediaUrls(posts);

    expect(posts[0].organization.logo).toBe(
      'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/organizations/logos/zeitnah.png?X-Amz-Date=20261128T000000Z&signed=fresh',
    );
    expect(posts[0].quotedPost.organization.logo).toBe(
      'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/organizations/logos/zeitnah.png?X-Amz-Date=20261128T000000Z&signed=fresh',
    );
    expect(posts[0].author.avatar).toBe(
      'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/avatars/u1.png?X-Amz-Date=20261128T000000Z&signed=fresh',
    );
    // Repeated identical logo URL within the batch should leverage per-call cache
    expect(mockSignedUrlService.generateSignedImageUrl).toHaveBeenCalledTimes(2);
    expect(mockSignedUrlService.generateSignedImageUrl).toHaveBeenCalledWith(
      'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/organizations/logos/zeitnah.png',
      86400 * 7,
    );
  });

  it('StoryService.resolveStoryMedia re-signs organization.logo and author.avatar without stale X-Amz params', async () => {
    const mockSignedUrlService = {
      generateSignedImageUrl: jest
        .fn()
        .mockImplementation(async (cleanUrl: string) => `${cleanUrl}?X-Amz-Date=20261128T000000Z&signed=story`),
    };

    const storyService = new StoryService(
      {} as any,
      {} as any,
      mockSignedUrlService as any,
    );

    const story = {
      _id: 'story-1',
      author: {
        avatar: 'organizations/avatars/a1.png?X-Amz-Date=20261013T000000Z',
      },
      organization: {
        logo: 'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/organizations/logos/z2.png?X-Amz-Date=20261013T000000Z',
      },
      media: [],
    };

    await (storyService as any).resolveStoryMedia(story, new Map());

    expect(story.organization.logo).toBe(
      'https://zeitnah-bucket.s3.ap-south-1.amazonaws.com/organizations/logos/z2.png?X-Amz-Date=20261128T000000Z&signed=story',
    );
    expect(story.author.avatar).toBe(
      'organizations/avatars/a1.png?X-Amz-Date=20261128T000000Z&signed=story',
    );
  });
});
