import { Router } from 'express';
import { getTickets, getTicket, createTicket, updateTicket, getCompaniesForSupport, getComments, addComment, getSupportAgents } from '../controllers/support.controller';
import { authenticate, requireRole } from '../middleware/auth.middleware';
import { addSupportCommentSchema, createSupportTicketSchema, idParamsSchema, updateSupportTicketSchema, validateBody, validateParams } from '../utils/validate';

const router = Router();
router.use(authenticate, requireRole('SUPER_ADMIN', 'COMPANY_ADMIN', 'HR', 'FINANCE', 'MANAGER', 'SUPERVISOR', 'EMPLOYEE'));

router.get('/', getTickets);
router.get('/companies', getCompaniesForSupport);
router.get('/agents', getSupportAgents);
router.get('/:id', validateParams(idParamsSchema), getTicket);
router.get('/:id/comments', validateParams(idParamsSchema), getComments);
router.post('/:id/comments', validateParams(idParamsSchema), validateBody(addSupportCommentSchema), addComment);
router.post('/', validateBody(createSupportTicketSchema), createTicket);
router.patch('/:id', validateParams(idParamsSchema), validateBody(updateSupportTicketSchema), updateTicket);

export default router;
