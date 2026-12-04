import { Module } from '@nestjs/common'
import { CreatePostController, DraftController } from './create-post.controller.js'
import { CreatePostService } from './create-post.service.js'

@Module({ controllers: [DraftController, CreatePostController], providers: [CreatePostService], exports: [CreatePostService] })
export class CreatePostModule {}
