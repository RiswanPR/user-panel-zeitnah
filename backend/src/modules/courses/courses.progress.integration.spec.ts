import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { CoursesService } from './courses.service';
import { Course, CourseSchema } from './schemas/course.schema';
import { User, UserSchema } from '../auth/schemas/user.schema';
import { ActiveStream } from './schemas/active-stream.schema';
import { CourseEnquiry } from './schemas/course-enquiry.schema';
import { SignedUrlService } from '../../common/aws/signed-url.service';
import { HlsService } from './hls.service';
import { EmailService } from '../../common/email/email.service';

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('Could not acquire free TCP port'));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

async function waitForPortOpen(
  proc: ChildProcess,
  port: number,
  timeoutMs = 15000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`mongod exited early with code ${proc.exitCode}`);
    }
    const opened = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.end();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (opened) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for mongod on 127.0.0.1:${port}`);
}

async function waitForMongodReady(
  proc: ChildProcess,
  uri: string,
  port: number,
  timeoutMs = 15000,
): Promise<Connection> {
  await waitForPortOpen(proc, port, timeoutMs);
  try {
    return await mongoose
      .createConnection(uri, {
        serverSelectionTimeoutMS: 5000,
        directConnection: true,
        family: 4,
        runtimeAdapters: { os },
      } as any)
      .asPromise();
  } catch (err: any) {
    const servers = err?.reason?.servers
      ? Array.from(err.reason.servers.entries())
      : undefined;
    throw new Error(
      `Mongo connect failed on ${uri}: ${err?.message || err} servers=${JSON.stringify(servers)}`,
    );
  }
}

describe('CoursesService — Real MongoDB Integration & Concurrency Suite', () => {
  let mongodProc: ChildProcess | null = null;
  let dbDir = '';
  let connection: Connection | null = null;
  let userModel: Model<any>;
  let courseModel: Model<any>;
  let service: CoursesService;

  const course1Id = new Types.ObjectId();
  const course2Id = new Types.ObjectId();
  const c1Class1Id = new Types.ObjectId();
  const c1Class2Id = new Types.ObjectId();
  const c2Class1Id = new Types.ObjectId();

  beforeAll(async () => {
    dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeitnah-mongo-int-'));
    const port = await findFreePort();

    mongodProc = spawn(
      'mongod',
      [
        '--dbpath',
        dbDir,
        '--port',
        String(port),
        '--bind_ip',
        '127.0.0.1',
        '--nounixsocket',
        '--logpath',
        path.join(dbDir, 'mongod.log'),
      ],
      { stdio: 'ignore' },
    );

    const uri = `mongodb://127.0.0.1:${port}/zeitnah_integration_test`;
    connection = await waitForMongodReady(mongodProc, uri, port);

    userModel = connection.model(User.name, UserSchema);
    courseModel = connection.model(Course.name, CourseSchema);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoursesService,
        { provide: getModelToken(Course.name), useValue: courseModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(ActiveStream.name), useValue: {} },
        { provide: getModelToken(CourseEnquiry.name), useValue: {} },
        {
          provide: SignedUrlService,
          useValue: {
            generateSignedImageUrl: jest
              .fn()
              .mockImplementation((url) => Promise.resolve(`signed-${url}`)),
            generateSignedVideoUrl: jest
              .fn()
              .mockImplementation((url) => Promise.resolve(`signed-${url}`)),
          },
        },
        { provide: HlsService, useValue: {} },
        { provide: EmailService, useValue: { sendEmail: jest.fn() } },
      ],
    }).compile();

    service = module.get<CoursesService>(CoursesService);

    await courseModel.create([
      {
        _id: course1Id,
        name: 'Integration Recorded Course 1',
        type: 'Recording',
        chapters: [
          {
            uniqueCode: 'INT-C1',
            title: 'Module 1',
            order: 1,
            classes: [
              {
                _id: c1Class1Id,
                title: 'Lesson 1',
                order: 1,
                duration: '10:00',
                videoSource: 'vdocipher',
                videoId: 'vdo-1',
              },
              {
                _id: c1Class2Id,
                title: 'Lesson 2',
                order: 2,
                duration: '10:00',
                videoSource: 'vdocipher',
                videoId: 'vdo-2',
              },
            ],
          },
        ],
      },
      {
        _id: course2Id,
        name: 'Integration Recorded Course 2',
        type: 'Recording',
        chapters: [
          {
            uniqueCode: 'INT-C2',
            title: 'Module 1',
            order: 1,
            classes: [
              {
                _id: c2Class1Id,
                title: 'Course 2 Lesson 1',
                order: 1,
                duration: '10:00',
                videoSource: 'vdocipher',
                videoId: 'vdo-3',
              },
            ],
          },
        ],
      },
    ]);
  }, 30000);

  afterAll(async () => {
    if (connection) {
      await connection.close().catch(() => {});
    }
    if (mongodProc && mongodProc.exitCode === null) {
      mongodProc.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (mongodProc && mongodProc.exitCode === null) {
            mongodProc.kill('SIGKILL');
          }
          resolve(undefined);
        }, 3000);
        mongodProc?.once('exit', () => {
          clearTimeout(timer);
          resolve(undefined);
        });
      });
    }
    if (dbDir) {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  });

  async function seedUser(overrides: Record<string, any> = {}) {
    return userModel.create({
      email: `user-${new Types.ObjectId().toString()}@test.local`,
      name: 'Integration Learner',
      username: `learner_${new Types.ObjectId().toString().slice(-8)}`,
      role: 'student',
      account_Status: { isActive: true, isBlocked: false, isDeleted: false },
      course: [
        {
          courseId: course1Id.toString(),
          courseName: 'Integration Recorded Course 1',
          classProgress: [],
          activityDates: [],
        },
        {
          courseId: course2Id.toString(),
          courseName: 'Integration Recorded Course 2',
          classProgress: [],
          activityDates: [],
        },
      ],
      gamification: {
        totalPoints: 50,
        level: 1,
        rank: 'Beginner',
        completedCourses: 0,
        completedClasses: 0,
        totalWatchMinutes: 0,
        profileCompletion: 40,
        achievements: [],
        rewardedClassIds: [],
        rewardedCourseIds: [],
        profileCompletionRewards: [40],
        rewardedMilestones: ['early_adopter'],
        activityDates: [],
        recentActivities: [],
      },
      ...overrides,
    });
  }

  it('persists progress via targeted update without clobbering unrelated enrollments or gamification properties', async () => {
    const user = await seedUser();

    await service.updateClassProgress(
      c1Class1Id.toString(),
      user._id.toString(),
      {
        currentTimeSeconds: 300,
        durationSeconds: 600,
        totalCoveredSeconds: 300,
        totalPlayedSeconds: 300,
      },
    );

    const fresh = await userModel.findById(user._id).lean();
    expect(fresh.__v).toBe(1);
    expect(fresh.course[0].classProgress).toHaveLength(1);
    expect(fresh.course[0].classProgress[0].progressPercent).toBe(50);
    expect(fresh.course[1].courseId).toBe(course2Id.toString());
    expect(fresh.gamification.profileCompletionRewards).toEqual([40]);
    expect(fresh.gamification.rewardedMilestones).toEqual(['early_adopter']);
  }, 15000);

  it('handles parallel updates across two different lessons in the same course without losing either', async () => {
    const user = await seedUser();
    const uid = user._id.toString();

    await Promise.all([
      service.updateClassProgress(c1Class1Id.toString(), uid, {
        currentTimeSeconds: 240,
        durationSeconds: 600,
        totalCoveredSeconds: 240,
        totalPlayedSeconds: 240,
      }),
      service.updateClassProgress(c1Class2Id.toString(), uid, {
        currentTimeSeconds: 360,
        durationSeconds: 600,
        totalCoveredSeconds: 360,
        totalPlayedSeconds: 360,
      }),
    ]);

    const fresh = await userModel.findById(user._id).lean();
    const savedClassIds = fresh.course[0].classProgress.map(
      (p: any) => p.classId,
    );
    expect(savedClassIds).toHaveLength(2);
    expect(savedClassIds).toContain(c1Class1Id.toString());
    expect(savedClassIds).toContain(c1Class2Id.toString());
    expect(fresh.course[0].learningProgress.watchedClasses).toBe(2);
    expect(fresh.__v).toBe(2);
  }, 15000);

  it('handles parallel updates across two different enrolled courses cleanly', async () => {
    const user = await seedUser();
    const uid = user._id.toString();

    await Promise.all([
      service.updateClassProgress(c1Class1Id.toString(), uid, {
        currentTimeSeconds: 180,
        durationSeconds: 600,
        totalCoveredSeconds: 180,
        totalPlayedSeconds: 180,
      }),
      service.updateClassProgress(c2Class1Id.toString(), uid, {
        currentTimeSeconds: 600,
        durationSeconds: 600,
        totalCoveredSeconds: 600,
        totalPlayedSeconds: 600,
        completed: true,
      }),
    ]);

    const fresh = await userModel.findById(user._id).lean();
    expect(fresh.course[0].classProgress).toHaveLength(1);
    expect(fresh.course[0].classProgress[0].progressPercent).toBe(30);
    expect(fresh.course[1].classProgress).toHaveLength(1);
    expect(fresh.course[1].classProgress[0].completed).toBe(true);
    expect(fresh.gamification.completedCourses).toBe(1);
    expect(fresh.gamification.completedClasses).toBe(1);
  }, 15000);

  it('awards class_completed reward exactly once under concurrent parallel completion calls', async () => {
    const user = await seedUser();
    const uid = user._id.toString();

    const results = await Promise.all([
      service.updateClassProgress(c1Class1Id.toString(), uid, {
        currentTimeSeconds: 600,
        durationSeconds: 600,
        totalCoveredSeconds: 600,
        totalPlayedSeconds: 600,
        completed: true,
      }),
      service.updateClassProgress(c1Class1Id.toString(), uid, {
        currentTimeSeconds: 600,
        durationSeconds: 600,
        totalCoveredSeconds: 600,
        totalPlayedSeconds: 600,
        completed: true,
      }),
    ]);

    const fresh = await userModel.findById(user._id).lean();
    expect(fresh.gamification.rewardedClassIds).toEqual([
      c1Class1Id.toString(),
    ]);
    // Base 50 + 10 watch mins (calculatePoints(10) = 10) + 25 class completion + 100? Wait: course1 has 2 classes so only class_completed
    const classRewardEvents = results.flatMap((r) =>
      (r.rewards || []).filter((rw: any) => rw.type === 'class_completed'),
    );
    expect(classRewardEvents).toHaveLength(1);
    expect(fresh.gamification.totalPoints).toBe(85);
  }, 15000);

  it('enforces optimistic concurrency safely on legacy documents with absent or null __v', async () => {
    const userNoV = await seedUser();
    await userModel.collection.updateOne(
      { _id: userNoV._id },
      { $unset: { __v: '' } },
    );

    await Promise.all([
      service.updateClassProgress(
        c1Class1Id.toString(),
        userNoV._id.toString(),
        {
          currentTimeSeconds: 180,
          durationSeconds: 600,
          totalCoveredSeconds: 180,
          totalPlayedSeconds: 180,
        },
      ),
      service.updateClassProgress(
        c1Class2Id.toString(),
        userNoV._id.toString(),
        {
          currentTimeSeconds: 300,
          durationSeconds: 600,
          totalCoveredSeconds: 300,
          totalPlayedSeconds: 300,
        },
      ),
    ]);

    const freshNoV = await userModel.findById(userNoV._id).lean();
    expect(freshNoV.course[0].classProgress).toHaveLength(2);
    expect(freshNoV.__v).toBeGreaterThanOrEqual(2);

    const userNullV = await seedUser();
    await userModel.collection.updateOne(
      { _id: userNullV._id },
      { $set: { __v: null } },
    );

    await Promise.all([
      service.updateClassProgress(
        c1Class1Id.toString(),
        userNullV._id.toString(),
        {
          currentTimeSeconds: 120,
          durationSeconds: 600,
          totalCoveredSeconds: 120,
          totalPlayedSeconds: 120,
        },
      ),
      service.updateClassProgress(
        c1Class2Id.toString(),
        userNullV._id.toString(),
        {
          currentTimeSeconds: 240,
          durationSeconds: 600,
          totalCoveredSeconds: 240,
          totalPlayedSeconds: 240,
        },
      ),
    ]);

    const freshNullV = await userModel.findById(userNullV._id).lean();
    expect(freshNullV.course[0].classProgress).toHaveLength(2);
    expect(freshNullV.__v).toBe(2);
  }, 15000);
});
