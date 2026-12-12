import React from 'react'

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'outline' | 'ghost' | 'destructive'
  size?: 'default' | 'sm' | 'lg' | 'icon'
}

const variantClasses = {
  default: 'bg-blue-600 text-white hover:bg-blue-700',
  outline: 'border border-gray-300 bg-white hover:bg-gray-50',
  ghost: 'hover:bg-gray-100',
  destructive: 'bg-red-600 text-white hover:bg-red-700',
}

const sizeClasses = {
  default: 'min-h-11 px-4 py-2 text-sm',
  sm: 'min-h-11 px-3 py-2 text-sm',
  lg: 'min-h-12 px-6 py-3 text-base',
  icon: 'min-h-11 min-w-11 p-2',
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'default',
  size = 'default',
  type = 'button',
  className = '',
  children,
  ...props
}) => (
  <button
    type={type}
    aria-label={props['aria-label'] || (size === 'icon' ? props.title : undefined)}
    className={`inline-flex items-center justify-center rounded-md font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:pointer-events-none ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
    {...props}
  >
    {children}
  </button>
)
