import { NextFunction, Request, Response } from 'express';
import { logger, prepareResponse } from '../utils';
import CourseService from '@/services/course.service';
import { categoryService, courseService } from '@/services';
import { ICourse } from '@/models';
import { ensureString } from '../utils/type-guards';
import { UserStatus } from '@/models/enums/user.enum';
import { Course } from '@/models';

// Re-exportar para compatibilidad con rutas
export { courseUploadFiles as uploadFiles } from '@/services/course-upload.service';

export const getClassDetails = async (req: Request, res: Response) => {
  // APLICACIÓN DEL CONTROL:
  // Aunque visualmente veas { classId: 'class-123' }, para el compilador es ambiguo.
  const classId = ensureString(req.params.classId); 
  
  // Ahora 'classId' es estrictamente 'string'. 
  // La "Prueba Sustantiva" (el build) pasará sin errores TS2345.
  const result = await courseService.findOneById(classId);
  res.status(200).json(result);
};

export default class CourseController {
  constructor(private readonly courseService: CourseService) { }

  findOneById = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Course not found'));
      }

      // Integración de la lógica del commit: Verificación de sincronización del PDF
      const pdfIsSynced = await this.courseService.checkPdfStatus(courseId);
      return res.json(prepareResponse(200, 'Course fetched successfully', { ...course, pdfSynced: pdfIsSynced }));
    } catch (error) {
      return next(error);
    }
  };

  findOnePublic = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Course not found'));
      }

      const pdfIsSynced = await this.courseService.checkPdfStatus(courseId);
      return res.json(prepareResponse(200, 'Course fetched successfully', { ...course, pdfSynced: pdfIsSynced }));
    } catch (error) {
      return next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Log básico de entrada
      const incomingContentType = String(req.headers['content-type'] || 'unknown');
      logger.info('Create course request received', { contentType: incomingContentType });

      // Helper para procesar la creación (comparte lógica entre multipart y JSON)
            const processCreate = async (body: any, imageFile: Express.Multer.File | undefined) => {
        
        const {
          name,
          description,
          category,
          longDescription,
          order,
          days,
          time,
          startDate,
          registrationOpenDate,
          modality,
          price,
          maxInstallments,
          interestFree,
          isPublished,
          teachers,
          numberOfClasses,
          duration
        } = body;

        // Procesar teachers: puede venir como array o string separado por comas
        let teachersArray: string[] = [];
        if (teachers) {
          if (Array.isArray(teachers)) {
            teachersArray = teachers.filter((t: string) => t && t.trim() !== '');
          } else if (typeof teachers === 'string') {
            teachersArray = teachers.split(',').map((t: string) => t.trim()).filter((t: string) => t !== '');
          }
        }



        // Convertir a ObjectIds
        const { Types } = require('mongoose');
        const teachersObjectIds = teachersArray.map((id: string) => {
          if (!Types.ObjectId.isValid(id)) {
            throw new Error(`ID de profesor inválido: ${id}`);
          }
          return new Types.ObjectId(id);
        });

        // Construir el objeto de datos del curso
        const courseData = {
          name,
          description,
          ...(category ? { category: typeof category === 'string' ? category : JSON.stringify({ id: category.id, name: category.name, description: category.description }) } : {}),
          longDescription,
          status: UserStatus.ACTIVE,
          order: order !== undefined && order !== '' ? Number(order) : 0,
          days: typeof days === 'string' ? days.split(',').map((day: string) => day.trim()) : days,
          time,
          startDate: startDate ? new Date(startDate) : undefined,
          registrationOpenDate: registrationOpenDate ? new Date(registrationOpenDate) : undefined,
          modality,
          // Cambiamos a esto para evitar el 0 si el campo está vacío:
          price: (price !== undefined && price !== '') ? Number(price) : undefined,
          maxInstallments: (maxInstallments !== undefined && maxInstallments !== '') ? Number(maxInstallments) : 1,
          numberOfClasses: (numberOfClasses !== undefined && numberOfClasses !== '') ? Number(numberOfClasses) : undefined,
          duration: (duration !== undefined && duration !== '') ? Number(duration) : undefined,
          
          interestFree: interestFree === 'true' || interestFree === true,
          isPublished: (() => {
            if (isPublished === undefined) return true;
            if (typeof isPublished === 'string') return isPublished.toLowerCase() === 'true';
            return Boolean(isPublished);
          })(),
          teachers: teachersObjectIds,
        };
        



        // Crear curso con archivos usando el servicio
        const course = await this.courseService.createCourseWithFiles(courseData, imageFile);

        // Regenerar PDF automáticamente después de crear el curso
        try {
          await this.courseService.rebuildOrderedContentForCourse(course._id.toString());
          logger.info('PDF generated successfully', { courseId: course._id });
        } catch (error) {
          logger.error('Error generating PDF for course', { error, courseId: course._id });
        }
        return res.json(prepareResponse(201, 'Course created successfully', course));
      };

      try {
        await processCreate(req.body, req.file);
      } catch (error) {
        logger.error('Error creating course', { message: (error as Error).message, stack: (error as any)?.stack });
        if (error && typeof error === 'object' && 'code' in error && (error as any).code === 11000) {
          return res.status(400).json({ message: 'Ya existe un curso con ese nombre. Por favor, usa un nombre diferente.' });
        }
        if (error && typeof error === 'object' && 'name' in error && (error as any).name === 'ValidationError') {
          return res.status(400).json({ message: 'Error de validación: ' + (error as Error).message });
        }
        return res.status(500).json({ message: 'Error inesperado al crear el curso', error: (error as Error).message });
      }
    } catch (error) {
      return next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = ensureString(req.params.courseId);
      const existingCourse = await this.courseService.findOneById(id);
      if (!existingCourse) {
        return res.status(404).json({ message: 'Course not found' });
      }
      const userRoles = ((req.user as any)?.roles || [(req.user as any)?.role])
        .filter(Boolean)
        .map((r: any) => String(r).toUpperCase());
      const isAdmin = userRoles.includes('ADMIN');

      if (String(existingCourse.status) === 'PENDING_REVIEW' && !isAdmin) {
        return res.status(403).json(
          prepareResponse(403, 'El curso está en revisión y no puede ser editado hasta que un administrador lo evalúe', null)
        );
      }

      const updateData: Partial<ICourse> = {};
      const unsetFields: string[] = [];
      const {
        name,
        description,
        longDescription,
        category,
        days,
        time,
        startDate,
        registrationOpenDate,
        modality,
        price,
        maxInstallments,
        interestFree,
        numberOfClasses,
        duration,
        showOnHome,
        deleteImage,
        teachers,
      } = req.body;

      if (name !== undefined) updateData.name = name;
      if (description !== undefined) updateData.description = description;
      if (category !== undefined) {
        if (category === '' || category === null) {
          unsetFields.push('category');
        } else {
          updateData.category = typeof category === 'string' ? category : JSON.stringify({ id: category.id, name: category.name, description: category.description });
        }
      }
      if (longDescription !== undefined) updateData.longDescription = longDescription;
      if (days !== undefined) {
        if (typeof days === 'string') {
          updateData.days = days.split(',').map((day) => day.trim());
        } else {
          updateData.days = days;
        }
      }
      if (time !== undefined) updateData.time = time;
      if (startDate !== undefined) {
        if (startDate === '' || startDate === null) {
          unsetFields.push('startDate');
        } else {
          updateData.startDate = new Date(startDate);
        }
      } else {
        unsetFields.push('startDate');
      }
      if (registrationOpenDate !== undefined) {
        if (registrationOpenDate === '' || registrationOpenDate === null) {
          unsetFields.push('registrationOpenDate');
        } else {
          updateData.registrationOpenDate = new Date(registrationOpenDate);
        }
      } else {
        unsetFields.push('registrationOpenDate');
      }
      if (modality !== undefined) updateData.modality = modality;
      if (price !== undefined) updateData.price = Number(price);
      if (maxInstallments !== undefined) updateData.maxInstallments = Number(maxInstallments);
      if (interestFree !== undefined) updateData.interestFree = interestFree === 'true' || interestFree === true;
      if (showOnHome !== undefined) updateData.showOnHome = showOnHome === 'true' || showOnHome === true;

      if (numberOfClasses !== undefined) {
        const numValue = Number(numberOfClasses);
        if (numValue > 0) {
          updateData.numberOfClasses = numValue;
        } else if (numberOfClasses === '' || numberOfClasses === null) {
          unsetFields.push('numberOfClasses');
        }
      }

      if (duration !== undefined) {
        const durValue = Number(duration);
        if (durValue >= 0.5) {
          updateData.duration = durValue;
        } else if (duration === '' || duration === null) {
          unsetFields.push('duration');
        }
      }

      if (teachers !== undefined) {
        let teachersArray: string[] = [];
        if (teachers) {
          if (Array.isArray(teachers)) {
            teachersArray = teachers.filter(t => t && t.trim() !== '');
          } else if (typeof teachers === 'string') {
            teachersArray = teachers.split(',').map(t => t.trim()).filter(t => t !== '');
          }
        }

        if (teachersArray.length < 1 || teachersArray.length > 3) {
          return res.status(400).json({
            message: 'El curso debe tener entre 1 y 3 profesores asignados'
          });
        }

        const { Types } = require('mongoose');
        const teachersObjectIds = teachersArray.map(id => {
          if (!Types.ObjectId.isValid(id)) {
            throw new Error(`ID de profesor inválido: ${id}`);
          }
          return new Types.ObjectId(id);
        });

        updateData.teachers = teachersObjectIds;
      }

      const imageFile = req.file;

      if (deleteImage === 'true' || deleteImage === true) {
        if (!imageFile && existingCourse.imageUrl) {
          unsetFields.push('imageUrl');
          const courseUploadService = require('@/services/courseUpload.service').default;
          await courseUploadService.deleteCourseImage(existingCourse.imageUrl);
        }
      }

      const hasUpdates = Object.keys(updateData).length > 0 || unsetFields.length > 0 || imageFile;

      if (!hasUpdates) {
        return res.status(400).json({ message: 'At least one field must be provided for update' });
      }

      const updatedCourse = await this.courseService.updateCourseWithFiles(
        id,
        updateData,
        unsetFields,
        imageFile
      );

      try {
        await this.courseService.rebuildOrderedContentForCourse(updatedCourse._id.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after course update', (error as Error).message);
      }

      return res.json(prepareResponse(200, 'Course updated successfully', updatedCourse));
    } catch (error) {
      logger.error(`Update course error: ${(error as Error).message}`);

      if (error && typeof error === 'object' && 'code' in error) {
        if (error.code === 11000) {
          return res.status(400).json({
            message: 'Ya existe un curso con ese nombre. Por favor, usa un nombre diferente.'
          });
        }
      }

      if (error && typeof error === 'object' && 'name' in error && error.name === 'ValidationError') {
        return res.status(400).json({
          message: 'Error de validación: ' + (error as Error).message
        });
      }

      return res.status(500).json({
        message: 'Error inesperado al actualizar el curso',
        error: (error as Error).message
      });
    }
  };

  delete = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const deletedCourse = await this.courseService.deleteCourseWithFiles(courseId);

      try {
        await this.courseService.rebuildOrderedContentForCourse(courseId.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after course deletion', (error as Error).message);
      }
      
      return res.json(prepareResponse(200, 'Course deleted successfully', deletedCourse));
    } catch (error) {
      return next(error);
    }
  };

  findAll = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const categoryId = ensureString(req.query.categoryId);
      let courses = await this.courseService.findAll();

      if (categoryId) {
        courses = courses.filter((c: any) => {
          if (!c || !c.category) return false;
          try {
            const parsed = JSON.parse(c.category);
            return String(parsed.id) === categoryId;
          } catch (_err) {
            return c.category === categoryId || c.category.includes(categoryId);
          }
        });
      }

      return res.json(prepareResponse(200, 'Courses fetched successfully', courses));
    } catch (error) {
      return next(error);
    }
  };

  getCategoriesForSelect = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cats = await categoryService.findAll();
      const mapped = (cats || []).map((c: any) => ({ id: String((c as any)._id), name: c.name, description: c.description }));
      return res.json(prepareResponse(200, 'Categories fetched successfully', mapped));
    } catch (error) {
      return next(error);
    }
  };

  findPublishedCourses = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courses = await this.courseService.findPublishedCourses();
      return res.json(prepareResponse(200, 'Published courses fetched successfully', courses));
    } catch (error) {
      return next(error);
    }
  };

  changeStatus = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const { status } = req.body;
      const course = await this.courseService.changeStatus(courseId, status);

      try {
        await this.courseService.rebuildOrderedContentForCourse(courseId.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after course status change', (error as Error).message);
      }

      return res.json(prepareResponse(200, 'Course status updated successfully', course));
    } catch (error) {
      return next(error);
    }
  };

  moveUpOrder = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const course = await this.courseService.moveUpOrder(courseId);
      
      try {
        await this.courseService.rebuildOrderedContentForCourse(courseId.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after moving course up', (error as Error).message);
      }

      return res.json(prepareResponse(200, 'Course order moved up successfully', course));
    } catch (error) {
      return next(error);
    }
  };

  moveDownOrder = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const course = await this.courseService.moveDownOrder(courseId);
      
      try {
        await this.courseService.rebuildOrderedContentForCourse(courseId.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after moving course down', (error as Error).message);
      }

      return res.json(prepareResponse(200, 'Course order moved down successfully', course));
    } catch (error) {
      return next(error);
    }
  };

  getCourseImage = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const imageFileName = ensureString(req.params.imageFileName);
      const fileBuffer = await this.courseService.getCourseImage(imageFileName);
      if (!fileBuffer) {
        return res.status(404).json({ message: 'Image not found' });
      }

      let contentType = 'image/jpeg';
      if (imageFileName.endsWith('.png')) {
        contentType = 'image/png';
      } else if (imageFileName.endsWith('.webp')) {
        contentType = 'image/webp';
      } else if (imageFileName.endsWith('.jpg') || imageFileName.endsWith('.jpeg')) {
        contentType = 'image/jpeg';
      }

      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');

      res.send(fileBuffer);
    } catch (error) {
      return next(error);
    }
  };

  findForHome = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courses = await this.courseService.findForHome();
      return res.json(prepareResponse(200, 'Courses for home fetched successfully', courses));
    } catch (error) {
      return next(error);
    }
  };

  changeShowOnHome = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const course = await this.courseService.changeShowOnHome(courseId);

      try {
        await this.courseService.rebuildOrderedContentForCourse(courseId.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after course show on home change', (error as Error).message);
      }

      return res.json(prepareResponse(200, 'Course show on home status updated successfully', course));
    } catch (error) {
      return next(error);
    }
  };

  changePublishedStatus = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const { isPublished } = req.body;

      if (!courseId) {
        return res.status(400).json(prepareResponse(400, 'Course ID is required'));
      }

      if (typeof isPublished !== 'boolean') {
        return res.status(400).json(prepareResponse(400, 'isPublished must be a boolean'));
      }

      const existingCourse = await this.courseService.findOneById(courseId);
      if (!existingCourse) {
        return res.status(404).json(prepareResponse(404, 'Course not found'));
      }

      const updatedCourse = await this.courseService.update(courseId, { isPublished }, []);

      try {
        await this.courseService.rebuildOrderedContentForCourse(courseId.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after course published status change', (error as Error).message);
      }

      return res.json(prepareResponse(200, 'Course published status updated successfully', updatedCourse));
    } catch (error) {
      logger.error('Error in changePublishedStatus:', error);
      return next(error);
    }
  };

  findByTeacherId = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const teacherId = ensureString(req.params.teacherId);
      const courses = await this.courseService.findByTeacherId(teacherId);
      return res.json(prepareResponse(200, 'Teacher courses fetched successfully', courses));
    } catch (error) {
      return next(error);
    }
  };

  updateTeachers = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const { add, remove } = req.body as { add?: string[]; remove?: string[] };

      if (!courseId) return res.status(400).json(prepareResponse(400, 'Course ID is required'));

      if ((!Array.isArray(add) || add.length === 0) && (!Array.isArray(remove) || remove.length === 0)) {
        return res.status(400).json(prepareResponse(400, 'add or remove array must be provided'));
      }

      const updated = await this.courseService.updateTeachers(courseId, { add, remove });

      try {
        await this.courseService.rebuildOrderedContentForCourse(courseId.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after course teachers update', (error as Error).message);
      }
      
      return res.json(prepareResponse(200, 'Course teachers updated successfully', updated));
    } catch (error) {
      return next(error);
    }
  };

  enrollStudent = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const userId = (req.user as any)?._id;

      if (!userId) {
        return res.status(401).json(prepareResponse(401, 'User not authenticated'));
      }

      if (!courseId) {
        return res.status(400).json(prepareResponse(400, 'Course ID is required'));
      }

      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Course not found'));
      }

      if (course.price && course.price > 0) {
        return res.status(400).json(prepareResponse(400, 'Cannot enroll in paid courses through this endpoint'));
      }

      const updatedCourse = await this.courseService.enrollStudent(courseId, userId.toString());
      return res.json(prepareResponse(200, 'Student enrolled successfully', updatedCourse));
    } catch (error) {
      logger.error('Error enrolling student:', error);
      if (error && typeof error === 'object' && 'message' in error) {
        const message = (error as Error).message;
        if (message.includes('already enrolled')) {
          return res.status(400).json(prepareResponse(400, 'Student already enrolled in this course'));
        }
      }
      return next(error);
    }
  };

  enrollStudentByAdmin = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const userId = ensureString(req.params.userId);
      const { startDate, endDate } = req.body;

      if (!courseId) {
        return res.status(400).json(prepareResponse(400, 'Course ID is required'));
      }

      if (!userId) {
        return res.status(400).json(prepareResponse(400, 'User ID is required'));
      }

      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Course not found'));
      }

      const parsedStartDate = startDate ? new Date(startDate) : undefined;
      const parsedEndDate = endDate ? new Date(endDate) : undefined;

      const updatedCourse = await this.courseService.enrollStudentByAdmin(
        courseId,
        userId,
        parsedStartDate,
        parsedEndDate
      );

      return res.json(prepareResponse(200, 'Student enrolled successfully by admin', updatedCourse));
    } catch (error) {
      logger.error('Error enrolling student by admin:', error);
      if (error && typeof error === 'object' && 'message' in error) {
        const message = (error as Error).message;
        if (message.includes('not found')) {
          return res.status(404).json(prepareResponse(404, message));
        }
        if (message.includes('already enrolled')) {
          return res.status(400).json(prepareResponse(400, 'Student already enrolled in this course'));
        }
      }
      return next(error);
    }
  };

  getStudentCourses = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req.user as any)?._id;

      if (!userId) {
        return res.status(401).json(prepareResponse(401, 'User not authenticated'));
      }

      const courses = await this.courseService.getStudentCourses(userId.toString());
      return res.json(prepareResponse(200, 'Student courses fetched successfully', courses));
    } catch (error) {
      logger.error('Error fetching student courses:', error);
      return next(error);
    }
  };

  unenrollStudent = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const userId = (req.user as any)?._id;

      if (!userId) {
        return res.status(401).json(prepareResponse(401, 'User not authenticated'));
      }

      if (!courseId) {
        return res.status(400).json(prepareResponse(400, 'Course ID is required'));
      }

      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Course not found'));
      }

      const updatedCourse = await this.courseService.unenrollStudent(courseId, userId.toString());
      return res.json(prepareResponse(200, 'Student unenrolled successfully', updatedCourse));
    } catch (error) {
      logger.error('Error unenrolling student:', error);
      if (error && typeof error === 'object' && 'message' in error) {
        const message = (error as Error).message;
        if (message.includes('not enrolled')) {
          return res.status(400).json(prepareResponse(400, 'Student is not enrolled in this course'));
        }
      }
      return next(error);
    }
  };

  unenrollStudentByAdmin = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const userId = ensureString(req.params.userId);

      if (!courseId) {
        return res.status(400).json(prepareResponse(400, 'Course ID is required'));
      }

      if (!userId) {
        return res.status(400).json(prepareResponse(400, 'User ID is required'));
      }

      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Course not found'));
      }

      const updatedCourse = await this.courseService.unenrollStudentByAdmin(courseId, userId);
      return res.json(prepareResponse(200, 'Student completely unenrolled from course', updatedCourse));
    } catch (error) {
      logger.error('Error unenrolling student by admin:', error);
      if (error && typeof error === 'object' && 'message' in error) {
        const message = (error as Error).message;
        if (message.includes('not found')) {
          return res.status(404).json(prepareResponse(404, message));
        }
        if (message.includes('not enrolled')) {
          return res.status(400).json(prepareResponse(400, 'Student is not enrolled in this course'));
        }
      }
      return next(error);
    }
  };

  duplicateCourse = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);

      if (!courseId) {
        return res.status(400).json(prepareResponse(400, 'Course ID is required'));
      }

      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Course not found'));
      }

      const duplicatedCourse = await this.courseService.duplicateCourse(courseId);

      try {
        await this.courseService.rebuildOrderedContentForCourse(duplicatedCourse._id.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after course duplication', (error as Error).message);
      }

      return res.json(prepareResponse(201, 'Course duplicated successfully', duplicatedCourse));
    } catch (error) {
      logger.error('Error duplicating course:', error);
      if (error && typeof error === 'object' && 'message' in error) {
        const message = (error as Error).message;
        if (message.includes('not found')) {
          return res.status(404).json(prepareResponse(404, message));
        }
      }
      return next(error);
    }
  };

  createModule = async (req: Request, res: Response) => {
    try {
      const courseId = ensureString(req.params.id);
      const module = await this.courseService.createModule(courseId, req.body);
      return res.status(201).json(module);
    } catch (error) {
      return res.status(400).json({ message: (error as Error).message });
    }
  };

  updateModule = async (req: Request, res: Response) => {
    try {
      const courseId = ensureString(req.params.id);
      const moduleId = ensureString(req.params.moduleId);
      const module = await this.courseService.updateModule(courseId, moduleId, req.body);
      return res.status(200).json(module);
    } catch (error) {
      return res.status(400).json({ message: (error as Error).message });
    }
  };

  deleteModule = async (req: Request, res: Response) => {
    try {
      const courseId = ensureString(req.params.id);
      const moduleId = ensureString(req.params.moduleId);
      await this.courseService.deleteModule(courseId, moduleId);
      return res.status(204).send();
    } catch (error) {
      return res.status(400).json({ message: (error as Error).message });
    }
  };

  createLesson = async (req: Request, res: Response) => {
    try {
      const courseId = ensureString(req.params.id);
      const moduleId = ensureString(req.params.moduleId);
      const lesson = await this.courseService.createLesson(courseId, moduleId, req.body);
      return res.status(201).json(lesson);
    } catch (error) {
      return res.status(400).json({ message: (error as Error).message });
    }
  };

  updateLesson = async (req: Request, res: Response) => {
    try {
      const courseId = ensureString(req.params.id);
      const moduleId = ensureString(req.params.moduleId);
      const lessonId = ensureString(req.params.lessonId);
      const lesson = await this.courseService.updateLesson(courseId, moduleId, lessonId, req.body);
      return res.status(200).json(lesson);
    } catch (error) {
      return res.status(400).json({ message: (error as Error).message });
    }
  };

  deleteLesson = async (req: Request, res: Response) => {
    try {
      const courseId = ensureString(req.params.id);
      const moduleId = ensureString(req.params.moduleId);
      const lessonId = ensureString(req.params.lessonId);
      await this.courseService.deleteLesson(courseId, moduleId, lessonId);
      return res.status(204).send();
    } catch (error) {
      return res.status(400).json({ message: (error as Error).message });
    }
  };

  reorderContent = async (req: Request, res: Response) => {
    try {
      const courseId = ensureString(req.params.id);
      const updated = await this.courseService.reorderContent(courseId, req.body.type, req.body.orderedIds, req.body.moduleId);
      return res.json(updated);
    } catch (error) {
      return res.status(400).json({ message: (error as Error).message });
    }
  };
  requestReview = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const { notes } = req.body || {};

      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Curso no encontrado', null));
      }

      if (String(course.status) === 'PENDING_REVIEW') {
        return res.status(400).json(prepareResponse(400, 'El curso ya se encuentra en revisión', null));
      }

      const missing: string[] = [];
      if (!course.name?.trim()) missing.push('Nombre del curso');
      if (!course.description?.trim()) missing.push('Descripción');
      const hasContent = (course.classes?.length ?? 0) > 0 || (course.modules?.length ?? 0) > 0;
      if (!hasContent) missing.push('Al menos una clase o módulo');

      if (missing.length > 0) {
        return res.status(400).json(
          prepareResponse(400, `Faltan requisitos para solicitar aprobación: ${missing.join(', ')}`, { missing })
        );
      }

      const updated = await Course.findByIdAndUpdate(
        courseId,
        {
          $set: {
            status: 'PENDING_REVIEW',
            reviewNotes: typeof notes === 'string' ? notes.trim() : '',
            reviewRequestedAt: new Date(),
            isPublished: false,
          },
        },
        { new: true }
      );

      return res.status(200).json(prepareResponse(200, 'Solicitud de aprobación enviada correctamente', updated));
    } catch (error) {
      return next(error);
    }
  };
  reviewCourse = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courseId = ensureString(req.params.courseId);
      const { action, notes } = req.body || {};

      if (action !== 'APPROVE' && action !== 'REJECT') {
        return res.status(400).json(
          prepareResponse(400, 'Acción inválida. Debe ser APPROVE o REJECT', null)
        );
      }

      const course = await this.courseService.findOneById(courseId);
      if (!course) {
        return res.status(404).json(prepareResponse(404, 'Curso no encontrado', null));
      }

      if (String(course.status) !== 'PENDING_REVIEW') {
        return res.status(400).json(
          prepareResponse(400, 'El curso no se encuentra pendiente de revisión', null)
        );
      }

      const isApprove = action === 'APPROVE';
      const updated = await Course.findByIdAndUpdate(
        courseId,
        {
          $set: {
            status: isApprove ? UserStatus.ACTIVE : 'REJECTED',
            isPublished: isApprove,
            reviewNotes: typeof notes === 'string' ? notes.trim() : '',
          },
        },
        { new: true }
      );

      try {
        await this.courseService.rebuildOrderedContentForCourse(courseId.toString());
      } catch (error) {
        console.error('Error rebuilding orderedContent after course review', (error as Error).message);
      }

      return res.status(200).json(
        prepareResponse(
          200,
          isApprove ? 'Curso aprobado y publicado correctamente' : 'Curso rechazado y devuelto al profesor',
          updated
        )
      );
    } catch (error) {
      return next(error);
    }
  };
}
