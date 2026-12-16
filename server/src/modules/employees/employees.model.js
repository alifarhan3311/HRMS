/**
 * modules/employees/employees.model.js
 * Mongoose schema for Employee. Field-level encryption is applied via
 * set/get transforms on sensitive fields, so callers work with plaintext
 * in application code while ciphertext is what's persisted/read from disk.
 * NOTE: reading encrypted getters requires { toJSON:{getters:true}, toObject:{getters:true} }.
 */
const mongoose = require('mongoose');
const { encryptField, decryptFieldSafe } = require('../../utils/crypto');

const employeesSchema = new mongoose.Schema(
  {
  employeeCode: { type: String, required: true, unique: true, immutable: true },
  fullName: { type: String, required: true },
  fatherName: { type: String },
  cnic: { type: String, required: true, set: encryptField, get: decryptFieldSafe },
  dateOfBirth: { type: Date },
  gender: { type: String },
  maritalStatus: { type: String },
  bloodGroup: { type: String },
  email: { type: String, required: true, unique: true, trim: true, lowercase: true },
  contactNumber: { type: String, set: encryptField, get: decryptFieldSafe },
  address: { type: String, set: encryptField, get: decryptFieldSafe },
  joiningDate: { type: Date, required: true },
  probationEndDate: { type: Date },
  probationStatus: { type: String, enum: ['ongoing', 'completed', 'extended'], default: 'ongoing' },
  department: { type: String, required: true, trim: true },
  workMode: { type: String, enum: ['office', 'wfh'], default: 'office' },
  managedDepartments: { type: [String], default: [] },
  designation: { type: String },
  managerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
  floorHeadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
  teamLeadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
  shiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shift' },
  currentSalary: { type: String, set: encryptField, get: decryptFieldSafe },
  salaryPaymentMethod: { type: String },
  salaryAccountNumber: { type: String, set: encryptField, get: decryptFieldSafe },
  salaryAccountTitle: { type: String, set: encryptField, get: decryptFieldSafe },
  status: {
    type: String,
    enum: ['active', 'inactive', 'on_leave', 'resigned'],
    default: 'active',
  },
  profilePicture: { type: String },
  emergencyContact: { type: String, set: encryptField, get: decryptFieldSafe },
  skills: { type: [String], default: [] },
  qualification: { type: String },
  experience: { type: String },
  salaryHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  lastIncrementAmount: { type: Number },
  lastIncrementDate: { type: Date },
  leaveBalance: {
    paid: { available: { type: Number, default: 12 }, used: { type: Number, default: 0 } },
    casual: { available: { type: Number, default: 0 }, used: { type: Number, default: 0 } },
    sick: { available: { type: Number, default: 8 }, used: { type: Number, default: 0 } },
    annual: { available: { type: Number, default: 14 }, used: { type: Number, default: 0 } },
  },
  leaveCycle: {
    basis: { type: String, enum: ['calendar_year'] },
    lastProcessedYear: Number,
    lastProcessedAt: Date,
    nextResetDate: Date,
    // Legacy field retained so old documents can be migrated safely.
    nextAnniversary: Date,
  },
  leaveBalanceInitialization: {
    year: Number,
    mode: { type: String, enum: ['full_year', 'prorated', 'manual'] },
    effectiveDate: Date,
    initializedAt: Date,
    initializedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
    notes: String,
  },
  leaveBalanceAdjustments: {
    type: [{
      year: Number,
      mode: { type: String, enum: ['full_year', 'prorated', 'manual'] },
      effectiveDate: Date,
      balances: mongoose.Schema.Types.Mixed,
      reason: String,
      adjustedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
      adjustedAt: { type: Date, default: Date.now },
      wasReinitialization: { type: Boolean, default: false },
    }],
    default: [],
  },
  lateCount: { type: Number, default: 0 },
  role: {
    type: String,
    enum: ['employee', 'team_lead', 'floor_head', 'manager', 'hr', 'admin', 'super_admin'],
    required: true,
  },
  // Card details
  employeeCardNumber: { type: String, immutable: true },
  biometricDeviceUserId: { type: String, trim: true },
  biometricStartDate: { type: Date },
  insuranceCardNumber: { type: String },

  // Exit / resignation
  exitDate: { type: Date },
  exitReason: { type: String },

  // Promotion history
  promotionHistory: {
    type: [
      {
        designation: String,
        department: String,
        role: String,
        currentSalary: String,
        incrementAmount: Number,
        effectiveDate: Date,
        remarks: String,
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
        changedAt: { type: Date, default: Date.now },
      },
    ],
    default: [],
  },

  passwordHash: { type: String, required: true, select: false },
  tokenVersion: { type: Number, default: 0 },
  monthlyTargetHours: { type: Number },
  companyId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Company' },
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
  },
  {
    timestamps: true,
    toJSON: { getters: true, virtuals: true },
    toObject: { getters: true, virtuals: true },
  }
);

employeesSchema.index({ companyId: 1 });
employeesSchema.index({ companyId: 1, status: 1, createdAt: -1 });
employeesSchema.index({ companyId: 1, department: 1, role: 1, status: 1 });
employeesSchema.index({ managerId: 1, status: 1 });
employeesSchema.index({ floorHeadId: 1, status: 1 });
employeesSchema.index({ companyId: 1, managedDepartments: 1, status: 1 });
employeesSchema.index({ teamLeadId: 1, status: 1 });
employeesSchema.index(
  { employeeCardNumber: 1 },
  { unique: true, partialFilterExpression: { employeeCardNumber: { $gt: '' } } }
);
employeesSchema.index(
  { companyId: 1, biometricDeviceUserId: 1 },
  { unique: true, partialFilterExpression: { biometricDeviceUserId: { $type: 'string', $gt: '' } } }
);

module.exports = mongoose.model('Employee', employeesSchema);
