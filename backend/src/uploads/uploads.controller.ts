import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { StorageService } from './storage.service';
import { ifNoneMatchMatches, UploadsService } from './uploads.service';

const NOT_FOUND = 'Not found';
const PUBLIC_IMAGE_CACHE_CONTROL = 'private, no-cache, max-age=0, must-revalidate';

@ApiTags('uploads')
@Controller('uploads')
export class UploadsController {
  constructor(
    private readonly uploads: UploadsService,
    private readonly storage: StorageService,
  ) {}

  /**
   * POST /uploads — owner-bound validated image (JPEG/PNG/WebP, <=5 MiB).
   * The file is re-encoded server-side (EXIF/metadata stripped) and stored
   * under a random private key; only the contract uploadId is returned.
   */
  @Post()
  @HttpCode(201)
  @UseGuards(AccessTokenGuard)
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ operationId: 'uploadMaterialPhoto', summary: 'uploadMaterialPhoto', description: 'Owner-bound validated JPEG/PNG/WebP <=5 MiB, private until public availability.' })
  async upload(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
  ): Promise<{ uploadId: string }> {
    const file = await request.file();
    if (!file) throw new BadRequestException('Invalid image file');
    let buffer: Buffer;
    try {
      buffer = await file.toBuffer();
    } catch {
      // Over the 5 MiB multipart limit -> validation-style failure, not 500.
      throw new BadRequestException('Invalid image file');
    }
    return this.uploads.createUpload(user, request.ip, buffer, file.mimetype);
  }

  /**
   * GET /uploads/:key — controlled object serving (internal route supporting
   * the contract imageUrl semantics): public only while the material is
   * AVAILABLE, otherwise donor / upload owner / member staff with a Bearer
   * token. Anything else is a generic 404 — no existence or tenant leak.
   */
  @Get(':key')
  @ApiOperation({ operationId: 'serveUpload', summary: 'serveUpload', description: 'Internal controlled object route backing Material.imageUrl; not part of the public contract surface.' })
  async serve(
    @Param('key') key: string,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<FastifyReply> {
    // Authentication/authorization are deliberately resolved before any
    // conditional-request logic; visibility is therefore always current.
    const user = await this.uploads.tryAuthenticate(request.headers.authorization);
    const image = await this.uploads.resolveAuthorizedImage(key, user);
    if (!image) throw new NotFoundException(NOT_FOUND);

    // Narrow cache exception: only currently public image content and only
    // for requests that do not carry credentials. Private/denied/error
    // responses keep the global no-store policy. Vary prevents an anonymous
    // cache entry from being selected for a credentialed request.
    const cacheablePublic = image.access === 'public' && request.headers.authorization === undefined;
    if (cacheablePublic && ifNoneMatchMatches(request.headers['if-none-match'] as string | undefined, image.etag)) {
      return reply
        .code(304)
        .header('cache-control', PUBLIC_IMAGE_CACHE_CONTROL)
        .header('etag', image.etag)
        .header('vary', 'Authorization')
        .send();
    }

    const body = await this.storage.getObject(key);
    if (!body) throw new NotFoundException(NOT_FOUND);

    reply.header('content-type', image.contentType).header('x-content-type-options', 'nosniff');
    if (cacheablePublic) {
      reply
        .header('cache-control', PUBLIC_IMAGE_CACHE_CONTROL)
        .header('etag', image.etag)
        .header('vary', 'Authorization');
    }
    return reply.send(body);
  }
}
