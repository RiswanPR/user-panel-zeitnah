import { Test, TestingModule } from '@nestjs/testing';
import { ValidationPipe, UnauthorizedException } from '@nestjs/common';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';
import { UpdateClassProgressDto } from './dto/update-class-progress.dto';

describe('CoursesController', () => {
  let controller: CoursesController;
  let mockCoursesService: any;

  beforeEach(async () => {
    mockCoursesService = {
      updateClassProgress: jest.fn(),
      getClassView: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CoursesController],
      providers: [
        {
          provide: CoursesService,
          useValue: mockCoursesService,
        },
      ],
    }).compile();

    controller = module.get<CoursesController>(CoursesController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('POST /courses/class/:classId/progress & UpdateClassProgressDto ValidationPipe', () => {
    const validationPipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    });

    it('passes authenticated req.user.userId and valid DTO to CoursesService.updateClassProgress', async () => {
      const dtoPayload = await validationPipe.transform(
        {
          currentTimeSeconds: 120,
          durationSeconds: 600,
          totalCoveredSeconds: 120,
          totalPlayedSeconds: 120,
          completed: false,
        },
        { type: 'body', metatype: UpdateClassProgressDto },
      );

      mockCoursesService.updateClassProgress.mockResolvedValue({
        classProgress: {
          classId: 'cls-1',
          progressPercent: 20,
          completed: false,
        },
      });

      const result = await controller.updateClassProgress('cls-1', dtoPayload, {
        user: { userId: 'auth-user-1' },
      });

      expect(result.classProgress.progressPercent).toBe(20);
      expect(mockCoursesService.updateClassProgress).toHaveBeenCalledWith(
        'cls-1',
        'auth-user-1',
        dtoPayload,
      );
    });

    it('throws UnauthorizedException if authenticated user ID is missing from request', () => {
      expect(() =>
        controller.updateClassProgress('cls-1', {}, { user: {} }),
      ).toThrow(UnauthorizedException);
    });

    it('rejects non-whitelisted fields such as userId or classId (ownership protection)', async () => {
      await expect(
        validationPipe.transform(
          { currentTimeSeconds: 10, userId: 'victim-user' },
          { type: 'body', metatype: UpdateClassProgressDto },
        ),
      ).rejects.toThrow();

      await expect(
        validationPipe.transform(
          { currentTimeSeconds: 10, classId: 'other-class' },
          { type: 'body', metatype: UpdateClassProgressDto },
        ),
      ).rejects.toThrow();
    });

    it('rejects negative, NaN, and Infinity numeric fields in UpdateClassProgressDto', async () => {
      await expect(
        validationPipe.transform(
          { currentTimeSeconds: -1 },
          { type: 'body', metatype: UpdateClassProgressDto },
        ),
      ).rejects.toThrow();

      await expect(
        validationPipe.transform(
          { durationSeconds: Number.NaN },
          { type: 'body', metatype: UpdateClassProgressDto },
        ),
      ).rejects.toThrow();

      await expect(
        validationPipe.transform(
          { totalCoveredSeconds: Number.POSITIVE_INFINITY },
          { type: 'body', metatype: UpdateClassProgressDto },
        ),
      ).rejects.toThrow();
    });
  });
});
