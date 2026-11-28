import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

import { Document } from 'mongoose';

import { Types } from 'mongoose';

export type CourseDocument = Course & Document;

// =========================
// EXERCISE
// =========================

@Schema({
  _id: true,
})
class Exercise {
  @Prop()
  title!: string;

  @Prop()
  file!: string;

  @Prop()
  type!: string;

  @Prop({ default: 0 })
  order!: number;
}

// =========================
// CLASS
// =========================

@Schema({
  _id: true,
})
class CourseClass {
  _id!: Types.ObjectId;

  @Prop()
  title!: string;

  @Prop()
  order!: number;

  @Prop()
  duration!: string;

  @Prop()
  description!: string;

  @Prop()
  coverImage!: string;

  @Prop()
  thumbnail!: string;

  @Prop()
  videoId!: string;

  @Prop()
  videoUrl!: string;

  @Prop()
  videoSource!: string;

  @Prop({
    default: Date.now,
  })
  createdAt!: Date;

  @Prop({
    type: [Exercise],
    default: [],
  })
  exercises!: Exercise[];
}

// =========================
// CHAPTER
// =========================

@Schema({
  _id: false,
})
class Chapter {
  @Prop()
  package!: string;

  @Prop()
  title!: string;

  @Prop()
  order!: number;

  @Prop()
  description!: string;

  @Prop()
  coverImage!: string;

  @Prop()
  imageName!: string;

  @Prop()
  uniqueCode!: string;

  @Prop()
  courseId!: string;

  @Prop({
    type: [CourseClass],
    default: [],
  })
  classes!: CourseClass[];
}

// =========================
// COURSE
// =========================

@Schema({
  timestamps: true,
})
export class Course {
  @Prop({
    required: true,
  })
  name!: string;

  @Prop({
    default: 'free',
  })
  accessType!: string;

  @Prop({
    default: '0',
  })
  Total_Fees!: string;

  @Prop({
    enum: ['online', 'Online', 'recording', 'Recording'],
  })
  type!: string;

  @Prop({
    default: '',
  })
  description!: string;

  @Prop({
    default: '',
  })
  coverImage!: string;

  @Prop()
  image!: string;

  @Prop({
    type: [Chapter],
    default: [],
  })
  chapters!: Chapter[];

  @Prop({ default: 0 })
  order!: number;
}

export const CourseSchema = SchemaFactory.createForClass(Course);

// Index for fast lookup by nested class ID — queried in getClassView,
// updateClassProgress, getSecureVideoPlayback, getSecurePlaylist, convertVideoToHls
CourseSchema.index({ 'chapters.classes._id': 1 });
CourseSchema.index({ 'chapters.uniqueCode': 1 });
