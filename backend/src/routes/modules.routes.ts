import { Router } from 'express';
import { getModules, getCompaniesForModules, toggleModule, getPermissions, updatePermission, createModule, updateModule, deleteModule } from '../controllers/modules.controller';
import { authenticate, requireRole } from '../middleware/auth.middleware';
import { createModuleSchema, toggleModuleSchema, updateModuleSchema, updateRolePermissionSchema, validateBody, validateObjectIdParam } from '../utils/validate';

const router = Router();
router.param('id', validateObjectIdParam);
router.use(authenticate, requireRole('SUPER_ADMIN'));

router.get('/', getModules);
router.get('/companies', getCompaniesForModules);
router.put('/toggle', validateBody(toggleModuleSchema), toggleModule);
router.get('/permissions', getPermissions);
router.put('/permissions', validateBody(updateRolePermissionSchema), updatePermission);

router.post('/', validateBody(createModuleSchema), createModule);
router.put('/:id', validateBody(updateModuleSchema), updateModule);
router.delete('/:id', deleteModule);

export default router;
