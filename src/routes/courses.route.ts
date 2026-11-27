import { Router } from 'express';
import { authorize } from '@/middlewares/auth.middleware';
import { requireAdmin, requireAdminOrCourseOwner, requireAdminOrVendedor } from '@/middlewares/adminSecurity.middleware';
import { courseController, courseAttachmentController } from '@/controllers';
import { courseRepository } from '@/repositories';
import { courseUploadFiles } from '@/services/course-upload.service';
import { requireActiveTeacher } from '@/middlewares/teacherSecurity.middleware';
import { uploadCourseAttachment } from '../middlewares/courseAttachment.middleware';
import { Course, User } from '@/models';

const router = Router();

// 🟢 PÚBLICO: Imágenes de cursos (sin autenticación para permitir carga en navegador)
router.get('/:imageFileName/image', courseController.getCourseImage);
// 🟢 PÚBLICO: Cursos para la home y catálogo público (sin autenticación)
router.get('/home', courseController.findForHome);
router.get('/public', courseController.findPublishedCourses);

// 🟡 AUTENTICADO: Listar y ver cursos
router.get('/published', authorize, courseController.findPublishedCourses); // Cursos publicados para estudiantes
router.get('/teacher/:teacherId', authorize, courseController.findByTeacherId); // Cursos de un profesor

// 🟡 AUTENTICADO: Rutas de estudiantes (DEBEN IR ANTES DE /:courseId)
router.get('/:courseId/students', authorize, requireActiveTeacher, async (req, res) => {
    try {
        const { courseId } = req.params;
        const userId = String(req.user?._id);

        const course = await Course.findById(courseId);
        if (!course) {
            return res.status(404).json({ message: 'Curso no encontrado' });
        }

        if (!course.teachers?.some((t: any) => String(t) === userId)) {
            return res.status(403).json({ message: 'Acceso denegado' });
        }

        const students = await User.find({ _id: { $in: course.students } })
            .select('name lastName education -_id');

        return res.json(students);
    } catch (error) {
        return res.status(500).json({ message: 'Error al obtener los estudiantes', error });
    }
});
router.get('/me/courses', authorize, courseController.getStudentCourses);

// 🟡 AUTENTICADO: Listar todos (solo admin y vendedor)
router.get('/', authorize, requireAdminOrVendedor, courseController.findAll); // Todos los cursos (solo admin/vendedor)

// 🟠 Administración: listado de categorías para selects (debe ir antes de /:courseId)
router.get('/categories', authorize, requireAdmin, courseController.getCategoriesForSelect);

// 🟡 AUTENTICADO: Adjuntos y videos de curso
router.post('/:id/attachments', authorize, uploadCourseAttachment.single('file'), courseAttachmentController.uploadCourseAttachment);
router.post('/:id/videos', authorize, courseAttachmentController.registerCourseVideo);

// 🟡 AUTENTICADO: Rutas específicas por courseId
router.get('/:courseId', authorize, courseController.findOneById); // Ver detalles del curso
router.post('/:courseId/enroll', authorize, courseController.enrollStudent); // Inscribirse en un curso gratis
router.post('/:courseId/unenroll', authorize, courseController.unenrollStudent); // Desinscribirse de un curso

router.post('/:id/modules', authorize, requireActiveTeacher, courseController.createModule);
router.put('/:id/modules/:moduleId', authorize, requireActiveTeacher, courseController.updateModule);
router.delete('/:id/modules/:moduleId', authorize, requireActiveTeacher, courseController.deleteModule);

router.post('/:id/modules/:moduleId/lessons', authorize, requireActiveTeacher, courseController.createLesson);
router.put('/:id/modules/:moduleId/lessons/:lessonId', authorize, requireActiveTeacher, courseController.updateLesson);
router.delete('/:id/modules/:moduleId/lessons/:lessonId', authorize, requireActiveTeacher, courseController.deleteLesson);

router.put('/:id/reorder', authorize, requireActiveTeacher, courseController.reorderContent);

// 🔴 ADMIN: Gestión manual de estudiantes (asociar/desasociar)
router.post('/:courseId/enroll/:userId', authorize, requireAdmin, courseController.enrollStudentByAdmin); // Asociar estudiante manualmente
router.delete('/:courseId/unenroll/:userId', authorize, requireAdmin, courseController.unenrollStudentByAdmin); // Desasociar estudiante completamente
// 🔴 ADMIN: Duplicar curso con todas sus clases y cuestionarios
router.post('/:courseId/duplicate', authorize, requireAdmin, courseController.duplicateCourse);
router.post('/course', authorize, requireAdmin, courseUploadFiles.single('imageFile'), courseController.create);
router.post('/course', authorize, requireAdmin, courseUploadFiles.single('imageFile'), courseController.create);
router.patch('/:courseId/teachers', authorize, requireAdminOrCourseOwner(courseRepository), courseController.updateTeachers);
router.post('/:courseId/request-review', authorize, requireAdminOrCourseOwner(courseRepository), courseController.requestReview);
router.patch('/:courseId', authorize, requireAdminOrCourseOwner(courseRepository), courseUploadFiles.single('imageFile'), courseController.update);
router.delete('/:courseId/delete', authorize, requireAdmin, courseController.delete);
router.patch('/:courseId/status', authorize, requireAdmin, courseController.changeStatus);
router.patch('/:courseId/up', authorize, requireAdmin, courseController.moveUpOrder);
router.patch('/:courseId/down', authorize, requireAdmin, courseController.moveDownOrder);
router.patch('/:courseId/showOnHome', authorize, requireAdmin, courseController.changeShowOnHome);
router.patch('/:courseId/published', authorize, requireAdmin, courseController.changePublishedStatus);

export default router;